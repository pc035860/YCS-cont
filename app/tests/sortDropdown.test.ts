import { strict as assert } from 'node:assert';
import test from 'node:test';

import { JSDOM } from 'jsdom';
import {
    createSortDropdown,
    describeSort,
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
import type { ResultSort, SortMode } from '../src/source/web-resources/search/resultSort';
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

test('planSortSearch: a picked sort leaves Likes for All but keeps Replied', () => {
    const plan = (filterParam: IParamSearch) => planSortSearch('length', { filterParam, hasQuery: true });
    assert.deepEqual(plan({ likes: true }), { param: { sortFirst: true } });
    assert.deepEqual(plan({ replied: true }), { param: { replied: true } });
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

const sortBy = (mode: SortMode, reversed = false): ResultSort => ({ mode, reversed });
const textOf = (mode: SortMode, scope: SortScope): string => describeSort(sortBy(mode), scope).text;

test('describeSort: shows the sort in effect', () => {
    assert.equal(textOf('default', allScope), 'Sort: Default ▾');
    assert.equal(textOf('likes', allScope), 'Sort: Likes ▾');
    assert.equal(textOf('likes', chatScope), 'Sort: By time (no likes here) ▾');
    assert.equal(textOf('replies', chatScope), 'Sort: By time (no replies here) ▾');
    assert.equal(textOf('length', chatScope), 'Sort: Length ▾');
    assert.equal(isSortModeAvailable('likes', chatScope), false);
    assert.equal(isSortModeAvailable('date', chatScope), true);
});

test('describeSort: the direction button says the current order and what a click changes it to', () => {
    const direction = (sort: ResultSort) => describeSort(sort, { filter: 'timestamp', hasComments: true }).direction;

    assert.equal(direction(sortBy('default')), null);
    assert.deepEqual(direction(sortBy('likes')), {
        title: 'Most liked first. Click for least liked first',
        reversed: false,
        disabled: false
    });
    assert.deepEqual(direction(sortBy('likes', true)), {
        title: 'Least liked first. Click for most liked first',
        reversed: true,
        disabled: false
    });
    assert.equal(direction(sortBy('date'))?.title, 'Newest first. Click for oldest first');
    assert.equal(direction(sortBy('videoTime'))?.title, 'Earliest video time first. Click for latest video time first');
    assert.equal(direction(sortBy('replies'))?.title, 'Most replies first. Click for fewest replies first');
    assert.equal(direction(sortBy('length'))?.title, 'Longest first. Click for shortest first');
});

test('describeSort: Random and Stamp Dist disable both buttons', () => {
    for (const filter of ['random', 'timestampViz'] as const) {
        const view = describeSort(sortBy('likes', true), { filter, hasComments: true });
        assert.equal(view.text, 'Sort: Likes ▾');
        assert.deepEqual([view.disabled, view.direction?.disabled, view.direction?.reversed], [true, true, true]);
        assert.equal(describeSort(sortBy('default'), { filter, hasComments: true }).direction, null);
    }
});

test('describeSort: a substitute order cannot be reversed', () => {
    const cases: Array<[SortMode, SortScope, string]> = [
        ['likes', chatScope, 'From the start of the video'],
        ['videoTime', { filter: 'timestamp', hasComments: false }, 'From the start of the video'],
        ['videoTime', { filter: 'images', hasComments: true }, 'Newest first']
    ];
    for (const [mode, scope, title] of cases) {
        assert.deepEqual(describeSort(sortBy(mode, true), scope).direction, { title, reversed: false, disabled: true });
    }
});

test('Video time: available with the Time stamps filter, shown as Date with any other', () => {
    const withFilter = (filter?: SortScope['filter'], hasComments = true): SortScope => ({ filter, hasComments });

    assert.equal(isSortModeAvailable('videoTime', withFilter('timestamp')), true);
    assert.equal(textOf('videoTime', withFilter('timestamp')), 'Sort: Video time ▾');

    for (const scope of [withFilter(), withFilter('images'), withFilter('replied'), withFilter('quickChat', false)]) {
        assert.equal(isSortModeAvailable('videoTime', scope), false);
        assert.equal(textOf('videoTime', scope), 'Sort: Date (no video time here) ▾');
    }

    // Time stamps found only in chat or transcript.
    assert.equal(isSortModeAvailable('videoTime', withFilter('timestamp', false)), false);
    assert.equal(textOf('videoTime', withFilter('timestamp', false)), 'Sort: By time ▾');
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
    directionButton: HTMLButtonElement;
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

    let sort: ResultSort = { mode: 'default', reversed: false };
    let scope = allScope;
    const picked: SortMode[] = [];
    let disabledCount = 0;
    const dropdown = createSortDropdown({
        getSort: () => sort,
        getShownScope: () => scope,
        getNextScope: () => scope,
        onSelect: (next) => {
            picked.push(next);
            sort = { mode: next, reversed: false };
            dropdown.sync();
        },
        onToggleDirection: () => {
            sort = { ...sort, reversed: !sort.reversed };
            dropdown.sync();
        },
        onDisabled: () => {
            disabledCount += 1;
            sort = { mode: 'default', reversed: false };
            dropdown.sync();
        },
        closeAllDropdowns: (except) => {
            if (dropdown.menu !== except) dropdown.menu.classList.remove('show');
        },
        setMenuVisibility: (menu, visible) => menu?.classList.toggle('show', visible)
    });
    dropdown.mount();

    try {
        run({
            document,
            dropdown,
            button: document.getElementById('ycs_sort_results') as HTMLButtonElement,
            directionButton: document.getElementById('ycs_sort_direction') as HTMLButtonElement,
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
        assert.deepEqual(order, [
            'ycs_btn_links',
            SORT_BUTTON_ID,
            'ycs_sort_direction',
            'ycs_btn_random',
            'ycs_btn_clear'
        ]);
        assert.equal(button.textContent, 'Sort: Likes ▾');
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

test('sort dropdown: the direction button follows the picked sort', () => {
    withDropdown(({ document, dropdown, button, directionButton, setScope }) => {
        const pick = (mode: SortMode): void => {
            button.click();
            dropdown.menu.querySelector<HTMLElement>(`[data-value="${mode}"]`)?.click();
        };
        const isUp = (): boolean => directionButton.querySelector('.bi-sort-up') !== null;
        assert.equal(directionButton.hidden, true);

        pick('likes');
        assert.deepEqual([directionButton.hidden, isUp()], [false, false]);
        assert.equal(button.nextElementSibling, directionButton);

        button.click();
        directionButton.click();
        assert.equal(isUp(), true);
        assert.equal(directionButton.getAttribute('aria-label'), 'Least liked first. Click for most liked first');
        assert.equal(dropdown.menu.classList.contains('show'), false);

        setScope({ filter: 'random', hasComments: true });
        dropdown.sync();
        assert.equal(directionButton.disabled, true);

        setScope(allScope);
        pick('default');
        assert.equal(directionButton.hidden, true);
        assert.equal(document.querySelectorAll('#ycs_sort_direction').length, 1);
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

        pick('length');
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
        assert.deepEqual(picked, ['date']);
        assert.equal(document.activeElement, button);

        press(' ');
        assert.ok(dropdown.menu.classList.contains('show'));
        press(' ');
        assert.equal(dropdown.menu.classList.contains('show'), false);

        press('ArrowUp');
        assert.equal((document.activeElement as HTMLElement).dataset.value, 'length');
        press('Escape');
        assert.equal(dropdown.menu.classList.contains('show'), false);
        assert.deepEqual(picked, ['date']);
    });
});

test('sort dropdown: Enter and Space turn the direction around, arrow keys leave the menu closed', () => {
    withDropdown(({ dropdown, button, directionButton, press }) => {
        button.click();
        dropdown.menu.querySelector<HTMLElement>('[data-value="date"]')?.click();
        const isUp = (): boolean => directionButton.querySelector('.bi-sort-up') !== null;

        directionButton.focus();
        press('Enter');
        assert.equal(isUp(), true);
        press(' ');
        assert.equal(isUp(), false);
        press('ArrowDown');
        assert.equal(dropdown.menu.classList.contains('show'), false);
    });
});

test('filter buttons: re-clicking the active filter flips it on Default and removes it under a picked sort', () => {
    const configs = FILTER_BUTTONS.filter(({ param }) =>
        ['links', 'replied', 'random', 'timestampViz', 'sortFirst'].includes(param)
    );
    const dom = new JSDOM(configs.map(({ elementId }) => `<button id="${elementId}">x</button>`).join(''));
    const { document } = dom.window;
    (globalThis as any).document = document;

    try {
        let overridden = false;
        let removed = 0;
        const searches: IParamSearch[] = [];
        registerFilterButtons({
            state: { get: createState, set: () => undefined },
            executeSearch: (param) => searches.push(param),
            setActiveFilter: (_param, element) => {
                document.querySelector('.ycs_btn_active')?.classList.remove('ycs_btn_active');
                element?.classList.add('ycs_btn_active');
            },
            isSortOverridden: () => overridden,
            removeFilter: () => {
                removed += 1;
            },
            buttonConfigs: configs
        });
        const click = (id: string): void => document.getElementById(id)?.click();

        click('ycs_btn_links');
        click('ycs_btn_links');
        assert.deepEqual(
            searches.map(({ sortOrder }) => sortOrder),
            ['newest', 'oldest']
        );
        click('ycs_btn_replied_comments');
        click('ycs_btn_replied_comments');
        assert.equal(removed, 0);

        overridden = true;
        for (const id of ['ycs_btn_links', 'ycs_btn_replied_comments']) {
            const before = removed;
            click(id);
            assert.equal(removed, before, 'the first click applies the filter');
            searches.length = 0;
            click(id);
            assert.equal(removed, before + 1);
            assert.equal(searches.length, 0);
        }
        for (const id of ['ycs_btn_random', 'ycs_btn_timestamp_viz', 'ycs_btn_sort_first']) {
            click(id);
            click(id);
        }
        assert.equal(removed, 2);
        assert.equal(searches.length, 6);
        assert.equal(document.getElementById('ycs_btn_links')?.dataset.sort, 'oldest', 'its direction is kept');
    } finally {
        delete (globalThis as any).document;
    }
});
