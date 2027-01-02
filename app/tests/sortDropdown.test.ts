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
import { createState } from '../src/source/web-resources/state';
import { registerFilterButtons } from '../src/source/web-resources/ui/filters';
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

interface Harness {
    document: Document;
    dropdown: SortDropdown;
    button: HTMLButtonElement;
    picked: SortMode[];
    setScope(scope: SortScope): void;
    press(key: string): void;
}

function withDropdown(run: (harness: Harness) => void): void {
    const dom = new JSDOM(
        '<div id="ycs-btn-panel"><button id="ycs_btn_links" title="Shows links (Oldest)" data-sort="oldest">Links</button></div>'
    );
    const { document } = dom.window;
    (globalThis as any).document = document;

    let mode: SortMode = 'default';
    let scope = allScope;
    const picked: SortMode[] = [];
    const dropdown = createSortDropdown({
        getMode: () => mode,
        getShownScope: () => scope,
        getNextScope: () => scope,
        onSelect: (next) => {
            picked.push(next);
            mode = next;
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

test('sort dropdown: stays first and keeps its state when the filter panel is rebuilt', () => {
    withDropdown(({ document, dropdown, button, picked }) => {
        const panel = document.getElementById('ycs-btn-panel') as HTMLElement;
        button.click();
        dropdown.menu.querySelector<HTMLElement>('[data-value="likes"]')?.click();
        assert.deepEqual(picked, ['likes']);

        panel.innerHTML = '<button id="ycs_btn_links" title="Shows links (Newest)">Links</button>';
        dropdown.mount();

        assert.ok(panel.firstElementChild?.contains(button));
        assert.equal(button.textContent, 'Sort: Most liked ▾');
        assert.equal(document.getElementById('ycs_btn_links')?.title, 'Shows links');
        // Filter code finds the active filter through this class.
        assert.equal(document.querySelector('.ycs_btn_active'), null);
    });
});

test('sort dropdown: hides button directions while a sort is picked and restores them on Default', () => {
    withDropdown(({ document, dropdown, button }) => {
        const panel = document.getElementById('ycs-btn-panel') as HTMLElement;
        const links = document.getElementById('ycs_btn_links') as HTMLElement;
        const pick = (mode: SortMode): void => {
            button.click();
            dropdown.menu.querySelector<HTMLElement>(`[data-value="${mode}"]`)?.click();
        };

        pick('longest');
        assert.ok(panel.classList.contains('ycs-sort-overridden'));
        assert.equal(links.title, 'Shows links');

        pick('default');
        assert.equal(panel.classList.contains('ycs-sort-overridden'), false);
        assert.equal(links.title, 'Shows links (Oldest)');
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
