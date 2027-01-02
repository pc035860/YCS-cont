import type { IParamSearch, ISelectedSearch } from '../../utils/interfaces/i_types';
import { SORT_BUTTON_ID } from '../../config/filterButtons';
import { SORT_SLOT_ID } from '../../utils/renderView';
import { isSortSupported } from '../search/resultSort';
import type { SortMode } from '../search/resultSort';
import type { CountBuckets } from '../state';
import { setSortDirectionVisible } from '../ui/filters';
import type { FilterParamKey } from '../ui/filters';

export const SORT_OPTIONS: Array<{ mode: SortMode; label: string }> = [
    { mode: 'default', label: 'Default' },
    { mode: 'newest', label: 'Newest' },
    { mode: 'oldest', label: 'Oldest' },
    { mode: 'videoTime', label: 'Video time' },
    { mode: 'likes', label: 'Most liked' },
    { mode: 'replies', label: 'Most replies' },
    { mode: 'longest', label: 'Longest' }
];

/** What a search run lists; decides which sorts can apply. */
export interface SortScope {
    filter?: FilterParamKey;
    /** False when the run lists only chat messages or transcript cues. */
    hasComments: boolean;
}

/** Scope of a search, from its type and, once it has run, from what it found. */
export function resolveSortScope(type: ISelectedSearch, filter?: FilterParamKey, found?: CountBuckets): SortScope {
    const foundOnlyOthers = !!found && found.comments === 0 && found.commentsChat + found.commentsTrVideo > 0;
    return { filter, hasComments: type === 'comments' || (type === 'all' && !foundOnlyOthers) };
}

/** Filters with an order of their own (shuffled pick, chart), which no sort can change. */
export function isSortlessFilter(filter?: FilterParamKey): boolean {
    return filter === 'random' || filter === 'timestampViz';
}

/** Filters that are themselves a sort: clicking one takes over from the dropdown, and vice versa. */
export function isSortingFilter(filter?: FilterParamKey | null): boolean {
    return filter === 'likes' || filter === 'replied';
}

export function isSortModeAvailable(mode: SortMode, scope: SortScope): boolean {
    if (mode === 'videoTime' && scope.filter !== 'timestamp') return false;
    return scope.hasComments || isSortSupported('chat', mode);
}

const VIDEO_TIME_REASON = 'Only comments with time stamps have a video time';

function getUnavailableReason(mode: SortMode): string {
    if (mode === 'videoTime') return VIDEO_TIME_REASON;
    return `Chat and transcript have no ${mode === 'likes' ? 'likes' : 'replies'}`;
}

export interface SortButtonView {
    text: string;
    title: string;
    disabled: boolean;
}

export function describeSortButton(mode: SortMode, scope: SortScope): SortButtonView {
    const label = SORT_OPTIONS.find((option) => option.mode === mode)?.label;
    if (isSortlessFilter(scope.filter)) {
        return { text: `Sort: ${label} ▾`, title: 'Sorting does not apply to this filter', disabled: true };
    }
    if (!isSortModeAvailable(mode, scope)) {
        if (mode === 'videoTime') {
            return scope.filter === 'timestamp'
                ? { text: 'Sort: By time ▾', title: VIDEO_TIME_REASON, disabled: false }
                : { text: 'Sort: Newest (no video time here) ▾', title: VIDEO_TIME_REASON, disabled: false };
        }
        const missing = mode === 'likes' ? 'likes' : 'replies';
        return {
            text: `Sort: By time (no ${missing} here) ▾`,
            title: `Chat and transcript have no ${missing}, so they stay in time order`,
            disabled: false
        };
    }
    return { text: `Sort: ${label} ▾`, title: 'Sort results', disabled: false };
}

/**
 * Search to run after picking a sort: `{ param }` re-runs (no param = no filter), `null` runs nothing.
 * A sort needs something to order, so with neither filter nor query it lists everything ("All").
 */
export function planSortSearch(
    mode: SortMode,
    current: {
        filterParam?: IParamSearch;
        hasQuery: boolean;
        /** Last run whose results are still on screen. */
        lastRun?: { param?: IParamSearch } | null;
    }
): { param?: IParamSearch } | null {
    const { filterParam, hasQuery, lastRun } = current;
    if (mode !== 'default' && (filterParam?.likes || filterParam?.replied)) return { param: { sortFirst: true } };
    if (filterParam || hasQuery) return { param: filterParam };
    if (mode !== 'default') return { param: { sortFirst: true } };
    return lastRun ? { param: lastRun.param } : null;
}

export interface SortDropdownDeps {
    getMode: () => SortMode;
    /** Scope of the results on screen: drives the button. */
    getShownScope: () => SortScope;
    /** Scope the next run would have: drives which menu items can be picked. */
    getNextScope: () => SortScope;
    onSelect: (mode: SortMode) => void;
    /** The dropdown was turned off in the settings while a sort was picked. */
    onDisabled: () => void;
    closeAllDropdowns: (except?: HTMLElement | null) => void;
    setMenuVisibility: (menu: HTMLElement | null, visible: boolean) => void;
}

export interface SortDropdown {
    menu: HTMLElement;
    /**
     * Put the dropdown in its slot; call again whenever the panel is rebuilt.
     * The panel has no slot when the user has turned the dropdown off.
     */
    mount: () => void;
    sync: () => void;
}

export function createSortDropdown(deps: SortDropdownDeps): SortDropdown {
    const wrap = document.createElement('div');
    wrap.className = 'ycs_dropdown_wrap ycs-sort';

    const button = document.createElement('button');
    button.id = SORT_BUTTON_ID;
    button.type = 'button';
    button.className = 'ycs-btn-search ycs-title ycs_dropdown_trigger';
    button.setAttribute('aria-haspopup', 'menu');

    const menu = document.createElement('div');
    menu.id = 'ycs_sort_results_menu';
    menu.className = 'ycs_dropdown_menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-hidden', 'true');

    wrap.append(button, menu);

    const isOpen = (): boolean => menu.classList.contains('show');

    menu.append(
        ...SORT_OPTIONS.map(({ mode, label }) => {
            const item = document.createElement('div');
            item.className = 'ycs_dropdown_item';
            item.dataset.value = mode;
            item.textContent = label;
            item.tabIndex = -1;
            item.setAttribute('role', 'menuitemradio');
            return item;
        })
    );

    /** Updates items in place, so an open menu keeps keyboard focus. */
    const syncMenu = (): void => {
        const scope = deps.getNextScope();
        for (const item of Array.from(menu.children) as HTMLElement[]) {
            const mode = item.dataset.value as SortMode;
            const active = mode === deps.getMode();
            const available = isSortModeAvailable(mode, scope);
            item.classList.toggle('ycs_dropdown_item--active', active);
            item.classList.toggle('ycs_disabled', !available);
            item.setAttribute('aria-checked', String(active));
            item.setAttribute('aria-disabled', String(!available));
            item.title = available ? '' : getUnavailableReason(mode);
        }
    };

    const close = (): void => {
        deps.setMenuVisibility(menu, false);
        button.focus();
    };

    const focusItem = (step: number): void => {
        const items = Array.from(menu.querySelectorAll<HTMLElement>('.ycs_dropdown_item:not(.ycs_disabled)'));
        const current = items.indexOf(document.activeElement as HTMLElement);
        const start = current === -1 && step < 0 ? 0 : current;
        items[(start + step + items.length) % items.length]?.focus();
    };

    const open = (): void => {
        syncMenu();
        deps.closeAllDropdowns(menu);
        deps.setMenuVisibility(menu, true);

        menu.classList.remove('ycs-menu-align-right');
        // Shorts clips at `.ycs-app-main`, inside the app's padding.
        const limit = wrap.closest('.ycs-app-main')?.getBoundingClientRect().right ?? Infinity;
        menu.classList.toggle('ycs-menu-align-right', menu.getBoundingClientRect().right > limit);
    };

    button.addEventListener('click', () => {
        if (isOpen()) {
            deps.setMenuVisibility(menu, false);
        } else {
            open();
        }
    });

    menu.addEventListener('click', (event) => {
        const item = (event.target as HTMLElement | null)?.closest<HTMLElement>('.ycs_dropdown_item');
        if (!item || item.classList.contains('ycs_disabled')) return;
        close();
        deps.onSelect(item.dataset.value as SortMode);
    });

    wrap.addEventListener('keydown', (event) => {
        if (event.key === 'Tab') {
            deps.setMenuVisibility(menu, false);
            return;
        }

        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            if (!isOpen()) open();
            focusItem(event.key === 'ArrowDown' ? 1 : -1);
        } else if (event.key === 'Escape' && isOpen()) {
            close();
        } else if (event.key === 'Enter' || event.key === ' ') {
            (event.target as HTMLElement).click();
        } else {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
    });

    // YouTube plays/pauses on the Space keyup and cancels the click a focused button would get from it,
    // so Space is handled on keydown above and its keyup stays here.
    wrap.addEventListener('keyup', (event) => {
        if (event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
    });

    const sync = (): void => {
        const mode = deps.getMode();
        const view = describeSortButton(mode, deps.getShownScope());
        button.textContent = view.text;
        button.title = view.title;
        button.disabled = view.disabled;
        // Not `.ycs_btn_active`: that class marks the one active filter and is looked up globally.
        button.classList.toggle('ycs-sort-btn--active', mode !== 'default');
        if (view.disabled) deps.setMenuVisibility(menu, false);
        if (isOpen()) syncMenu();
        setSortDirectionVisible(mode === 'default');
    };

    return {
        menu,
        mount: () => {
            document.getElementById(SORT_SLOT_ID)?.replaceWith(wrap);
            const next = wrap.nextElementSibling;
            wrap.classList.toggle(
                'ycs-sort--divided',
                !wrap.previousElementSibling && !!next && next.id !== 'ycs_btn_clear'
            );
            if (isOpen()) deps.setMenuVisibility(menu, false);
            if (!wrap.isConnected && deps.getMode() !== 'default') {
                deps.onDisabled();
            } else {
                sync();
            }
        },
        sync
    };
}
