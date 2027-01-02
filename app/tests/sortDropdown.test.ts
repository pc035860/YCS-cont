import { strict as assert } from 'node:assert';
import test from 'node:test';

import { JSDOM } from 'jsdom';
import {
    createSortDropdown,
    describeSortButton,
    isSortModeAvailable,
    planSortSearch,
    resolveSortScope
} from '../src/source/web-resources/features/sortDropdown';
import { SORT_BUTTON_ID, mergeFilterButtonsWithDefaults } from '../src/source/config/filterButtons';
import { options } from '../src/source/config/options';
import { loadFilterButtons } from '../src/source/utils/renderView';
import { createState } from '../src/source/web-resources/state';
import {
    FILTER_BUTTONS,
    getDynamicFilterButtonConfigs,
    registerFilterButtons
} from '../src/source/web-resources/ui/filters';
import type { FilterButtonSetting } from '../src/source/config/filterButtons';
import type { SortDropdown, SortScope } from '../src/source/web-resources/features/sortDropdown';
import type { SortMode } from '../src/source/web-resources/search/resultSort';
import type { IParamSearch } from '../src/source/utils/interfaces/i_types';

const allScope: SortScope = { hasComments: true };
const chatScope: SortScope = { hasComments: false };

test('planSortSearch: re-runs the active filter or the text search', () => {
    const images: IParamSearch = { images: true, sortOrder: 'oldest' };
    for (const mode of ['likes', 'default'] as const) {
        assert.deepEqual(planSortSearch(mode, { filterParam: images, hasQuery: false }), { param: images });
        assert.deepEqual(planSortSearch(mode, { hasQuery: true }), { param: undefined });
    }
});

test('planSortSearch: picking a sort leaves Likes / Replied for All', () => {
    for (const filterParam of [{ likes: true }, { replied: true }]) {
        assert.deepEqual(planSortSearch('longest', { filterParam, hasQuery: true }), { param: { sortFirst: true } });
    }
});

test('planSortSearch: with no filter and no query a sort lists All, Default runs only to restore results', () => {
    assert.deepEqual(planSortSearch('likes', { hasQuery: false }), { param: { sortFirst: true } });
    assert.equal(planSortSearch('default', { hasQuery: false, lastRun: null }), null);
    assert.deepEqual(planSortSearch('default', { hasQuery: false, lastRun: { param: { sortFirst: true } } }), {
        param: { sortFirst: true }
    });
});

test('resolveSortScope: tells chat/transcript-only runs from runs with comments', () => {
    const found = (comments: number, commentsChat: number) => ({ comments, commentsChat, commentsTrVideo: 0 });

    assert.equal(resolveSortScope('comments').hasComments, true);
    assert.equal(resolveSortScope('chat').hasComments, false);
    assert.equal(resolveSortScope('video').hasComments, false);
    assert.equal(resolveSortScope('all').hasComments, true);
    assert.equal(resolveSortScope('all', 'donated', found(2, 5)).hasComments, true);
    assert.equal(resolveSortScope('all', 'donated', found(0, 5)).hasComments, false);
    assert.equal(resolveSortScope('all', 'images', found(0, 0)).hasComments, true);
});

test('describeSortButton: shows the sort in effect', () => {
    assert.equal(describeSortButton('default', allScope).text, 'Sort: Default ▾');
    assert.equal(describeSortButton('likes', allScope).text, 'Sort: Most liked ▾');
    assert.equal(describeSortButton('likes', chatScope).text, 'Sort: By time (no likes here) ▾');
    assert.equal(describeSortButton('replies', chatScope).text, 'Sort: By time (no replies here) ▾');
    assert.equal(describeSortButton('longest', chatScope).text, 'Sort: Longest ▾');
    for (const filter of ['random', 'timestampViz'] as const) {
        const view = describeSortButton('likes', { filter, hasComments: true });
        assert.equal(view.disabled, true);
        assert.equal(view.text, 'Sort: Most liked ▾');
    }
    assert.equal(isSortModeAvailable('likes', chatScope), false);
    assert.equal(isSortModeAvailable('newest', chatScope), true);
});

test('Video time: available with the Time stamps filter, shown as Newest with any other', () => {
    const text = (scope: SortScope): string => describeSortButton('videoTime', scope).text;
    const withFilter = (filter?: SortScope['filter'], hasComments = true): SortScope => ({ filter, hasComments });

    assert.equal(isSortModeAvailable('videoTime', withFilter('timestamp')), true);
    assert.equal(text(withFilter('timestamp')), 'Sort: Video time ▾');

    for (const scope of [withFilter(), withFilter('images'), withFilter('likes'), withFilter('quickChat', false)]) {
        assert.equal(isSortModeAvailable('videoTime', scope), false);
        assert.equal(text(scope), 'Sort: Newest (no video time here) ▾');
    }

    // Time stamps found only in chat or transcript.
    assert.equal(isSortModeAvailable('videoTime', withFilter('timestamp', false)), false);
    assert.equal(text(withFilter('timestamp', false)), 'Sort: By time ▾');

    const random = describeSortButton('videoTime', withFilter('random'));
    assert.deepEqual([random.text, random.disabled], ['Sort: Video time ▾', true]);
});

/** A full stored list: the given ids enabled and in front, every other button off. */
function buttons(...enabledIds: string[]): FilterButtonSetting[] {
    return [
        ...enabledIds.map((id) => ({ id, enabled: true })),
        ...options.filterButtons.filter(({ id }) => !enabledIds.includes(id)).map(({ id }) => ({ id, enabled: false }))
    ];
}

interface Harness {
    document: Document;
    dropdown: SortDropdown;
    button: HTMLButtonElement;
    picked: SortMode[];
    disabledCalls(): number;
    setScope(scope: SortScope): void;
    press(key: string): void;
}

function withDropdown(run: (harness: Harness) => void): void {
    const dom = new JSDOM('<div class="ycs-app"><div class="ycs-app-main"><div id="ycs-btn-panel"></div></div></div>');
    const { document } = dom.window;
    (globalThis as any).document = document;
    loadFilterButtons(buttons('ycs_sort_results', 'ycs_btn_links'));

    let mode: SortMode = 'default';
    let scope = allScope;
    const picked: SortMode[] = [];
    let disabledCount = 0;
    const dropdown = createSortDropdown({
        getMode: () => mode,
        getShownScope: () => scope,
        getNextScope: () => scope,
        onSelect: (next) => {
            picked.push(next);
            mode = next;
            dropdown.sync();
        },
        onDisabled: () => {
            disabledCount += 1;
            mode = 'default';
            dropdown.sync();
        },
        closeAllDropdowns: () => undefined,
        setMenuVisibility: (menu, visible) => menu?.classList.toggle('show', visible)
    });
    dropdown.mount();

    try {
        run({
            document,
            dropdown,
            button: document.getElementById('ycs_sort_results') as HTMLButtonElement,
            picked,
            disabledCalls: () => disabledCount,
            setScope: (next) => {
                scope = next;
            },
            press: (key) =>
                document.activeElement?.dispatchEvent(
                    new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
                )
        });
    } finally {
        delete (globalThis as any).document;
    }
}

test('button list: an older saved list gets Sort first and keeps the rest as it was', () => {
    const saved = options.filterButtons
        .filter(({ id }) => id !== SORT_BUTTON_ID)
        .map(({ id }, i) => ({ id, enabled: i % 3 !== 0 }))
        .reverse();

    const upgraded = mergeFilterButtonsWithDefaults(saved, options.filterButtons);
    assert.deepEqual(upgraded, [{ id: SORT_BUTTON_ID, enabled: true }, ...saved]);

    const moved = [...saved, { id: SORT_BUTTON_ID, enabled: false }];
    for (const list of [upgraded, moved]) {
        assert.deepEqual(mergeFilterButtonsWithDefaults(structuredClone(list), options.filterButtons), list);
    }
});

test('button list: Sort is not a filter', () => {
    assert.equal(options.filterButtons[0].id, SORT_BUTTON_ID);
    assert.ok(!FILTER_BUTTONS.some(({ elementId }) => elementId === SORT_BUTTON_ID));
    assert.deepEqual(getDynamicFilterButtonConfigs(buttons(SORT_BUTTON_ID)), []);
});

test('sort dropdown: takes its place from the button list and keeps its state when the panel is rebuilt', () => {
    withDropdown(({ document, dropdown, button, picked }) => {
        button.click();
        dropdown.menu.querySelector<HTMLElement>('[data-value="likes"]')?.click();
        assert.deepEqual(picked, ['likes']);

        loadFilterButtons(buttons('ycs_btn_links', SORT_BUTTON_ID, 'ycs_btn_random'));
        dropdown.mount();

        const order = Array.from(document.querySelectorAll('#ycs-btn-panel button')).map(({ id }) => id);
        assert.deepEqual(order, ['ycs_btn_links', SORT_BUTTON_ID, 'ycs_btn_random', 'ycs_btn_clear']);
        assert.equal(button.textContent, 'Sort: Most liked ▾');
        assert.equal(
            document.getElementById('ycs_btn_links')?.title,
            'Shows links in comments, replies, chat, video transcript'
        );
        // Filter code finds the active filter through this class.
        assert.equal(document.querySelector('.ycs_btn_active'), null);
    });
});

test('sort dropdown: has a separator only when first with a filter button after it', () => {
    withDropdown(({ document, dropdown }) => {
        const hasSeparator = (...ids: string[]): boolean => {
            loadFilterButtons(buttons(...ids));
            dropdown.mount();
            return document.querySelector('.ycs-sort--divided') !== null;
        };

        assert.equal(hasSeparator(SORT_BUTTON_ID, 'ycs_btn_links'), true);
        assert.equal(hasSeparator('ycs_btn_links', SORT_BUTTON_ID, 'ycs_btn_random'), false);
        assert.equal(hasSeparator('ycs_btn_links', SORT_BUTTON_ID), false);
        assert.equal(hasSeparator(SORT_BUTTON_ID), false);
    });
});

test('sort dropdown: the menu opens toward the left when it would leave the clipped area', () => {
    withDropdown(({ document, dropdown, button }) => {
        const setRight = (element: Element | null, right: number): void => {
            if (element) element.getBoundingClientRect = () => ({ right }) as DOMRect;
        };
        const opensLeft = (menuRight: number): boolean => {
            setRight(dropdown.menu, menuRight);
            button.click();
            button.click();
            return dropdown.menu.classList.contains('ycs-menu-align-right');
        };
        setRight(document.querySelector('.ycs-app'), 416);
        setRight(document.querySelector('.ycs-app-main'), 400);

        assert.equal(opensLeft(410), true);
        assert.equal(opensLeft(400), false);
    });
});

test('sort dropdown: a panel rebuild closes the open menu', () => {
    withDropdown(({ dropdown, button }) => {
        button.click();
        assert.ok(dropdown.menu.classList.contains('show'));
        loadFilterButtons(buttons('ycs_btn_links', SORT_BUTTON_ID));
        dropdown.mount();
        assert.equal(dropdown.menu.classList.contains('show'), false);
    });
});

test('sort dropdown: turning it off leaves no trace and drops a picked sort', () => {
    withDropdown(({ document, dropdown, button, disabledCalls }) => {
        const panel = document.getElementById('ycs-btn-panel') as HTMLElement;
        const turnOff = (): void => {
            loadFilterButtons(buttons('ycs_btn_links'));
            dropdown.mount();
        };

        turnOff();
        assert.equal(disabledCalls(), 0);
        assert.deepEqual(
            Array.from(panel.children).map(({ id }) => id),
            ['ycs_btn_links', 'ycs_btn_clear']
        );

        loadFilterButtons(buttons(SORT_BUTTON_ID, 'ycs_btn_links'));
        dropdown.mount();
        button.click();
        dropdown.menu.querySelector<HTMLElement>('[data-value="likes"]')?.click();
        turnOff();
        assert.equal(disabledCalls(), 1);
        assert.equal(panel.classList.contains('ycs-sort-overridden'), false);
        assert.match(document.getElementById('ycs_btn_links')?.title ?? '', /\(Newest\)$/);
    });
});

test('sort dropdown: hides button directions while a sort is picked and restores them on Default', () => {
    withDropdown(({ document, dropdown, button }) => {
        const panel = document.getElementById('ycs-btn-panel') as HTMLElement;
        const links = document.getElementById('ycs_btn_links') as HTMLElement;
        links.dataset.sort = 'oldest';
        const pick = (mode: SortMode): void => {
            button.click();
            dropdown.menu.querySelector<HTMLElement>(`[data-value="${mode}"]`)?.click();
        };

        pick('longest');
        assert.ok(panel.classList.contains('ycs-sort-overridden'));
        assert.equal(links.title, 'Shows links in comments, replies, chat, video transcript');

        pick('default');
        assert.equal(panel.classList.contains('ycs-sort-overridden'), false);
        assert.equal(links.title, 'Shows links in comments, replies, chat, video transcript (Oldest)');
        assert.equal(links.dataset.sort, 'oldest');
    });
});

test('sort dropdown: unavailable sorts cannot be picked', () => {
    withDropdown(({ dropdown, button, picked, setScope }) => {
        setScope(chatScope);
        button.click();
        const likes = dropdown.menu.querySelector<HTMLElement>('[data-value="likes"]');
        assert.equal(likes?.getAttribute('aria-disabled'), 'true');
        likes?.click();
        assert.deepEqual(picked, []);

        setScope(allScope);
        dropdown.sync();
        const videoTime = dropdown.menu.querySelector<HTMLElement>('[data-value="videoTime"]');
        assert.equal(videoTime?.getAttribute('aria-disabled'), 'true');
        assert.equal(videoTime?.title, 'Only comments with time stamps have a video time');
        assert.equal(likes?.getAttribute('aria-disabled'), 'false', 'an open menu follows the results');

        setScope({ filter: 'random', hasComments: true });
        dropdown.sync();
        assert.equal(button.disabled, true);
        assert.equal(dropdown.menu.classList.contains('show'), false);
    });
});

test('sort dropdown: arrow keys, Enter and Escape', () => {
    withDropdown(({ document, dropdown, button, picked, press }) => {
        button.focus();
        press('ArrowDown');
        press('ArrowDown');
        press('Enter');
        assert.deepEqual(picked, ['newest']);
        assert.equal(document.activeElement, button);

        press(' ');
        assert.ok(dropdown.menu.classList.contains('show'));
        press(' ');
        assert.equal(dropdown.menu.classList.contains('show'), false);

        press('ArrowUp');
        assert.equal((document.activeElement as HTMLElement).dataset.value, 'longest');
        press('Escape');
        assert.equal(dropdown.menu.classList.contains('show'), false);
        assert.deepEqual(picked, ['newest']);
    });
});

test('filter buttons: re-clicking the active filter flips its direction only on Default', () => {
    const dom = new JSDOM('<button id="ycs_btn_links" data-sort="newest">Links</button>');
    (globalThis as any).document = dom.window.document;

    try {
        let overridden = true;
        const orders: Array<string | undefined> = [];
        registerFilterButtons({
            state: { get: createState, set: () => undefined },
            executeSearch: (param) => orders.push(param.sortOrder),
            setActiveFilter: (_param, element) => element?.classList.add('ycs_btn_active'),
            isSortOverridden: () => overridden,
            buttonConfigs: [{ elementId: 'ycs_btn_links', param: 'links', supportsSort: true }]
        });
        const links = dom.window.document.getElementById('ycs_btn_links') as HTMLElement;

        links.click();
        links.click();
        overridden = false;
        links.click();
        assert.deepEqual(orders, ['newest', 'newest', 'oldest']);
    } finally {
        delete (globalThis as any).document;
    }
});
