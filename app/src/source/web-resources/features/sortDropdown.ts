import type { IParamSearch, ISelectedSearch } from '../../utils/interfaces/i_types';
import { iconSortDown, iconSortUp } from '../../utils/icons';
import { SORT_BUTTON_ID } from '../../config/filterButtons';
import { SORT_SLOT_ID } from '../../utils/renderView';
import { isSortSupported } from '../search/resultSort';
import type { ResultSort, SortMode } from '../search/resultSort';
import type { CountBuckets } from '../state';
import { setSortDirectionVisible } from '../ui/filters';
import type { FilterParamKey } from '../ui/filters';

export const SORT_OPTIONS: Array<{ mode: SortMode; label: string }> = [
    { mode: 'default', label: 'Default' },
    { mode: 'date', label: 'Date' },
    { mode: 'videoTime', label: 'Video time' },
    { mode: 'likes', label: 'Likes' },
    { mode: 'replies', label: 'Replies' },
    { mode: 'length', label: 'Length' }
];

/** Each sort's own direction, then the reversed one. */
const DIRECTIONS: Record<Exclude<SortMode, 'default'>, [string, string]> = {
    date: ['Newest first', 'Oldest first'],
    videoTime: ['Earliest video time first', 'Latest video time first'],
    likes: ['Most liked first', 'Least liked first'],
    replies: ['Most replies first', 'Fewest replies first'],
    length: ['Longest first', 'Shortest first']
};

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

/** `Likes` filters nothing out, it is a sort: clicking it takes over from the dropdown, and vice versa. */
export function isSortingFilter(filter?: FilterParamKey | null): boolean {
    return filter === 'likes';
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

export interface SortView {
    text: string;
    title: string;
    disabled: boolean;
    /** Direction button; null hides it. */
    direction: { title: string; reversed: boolean; disabled: boolean } | null;
}

export function describeSort({ mode, reversed }: ResultSort, scope: SortScope): SortView {
    const label = SORT_OPTIONS.find((option) => option.mode === mode)?.label;
    const sortless = isSortlessFilter(scope.filter);
    const title = sortless ? 'Sorting does not apply to this filter' : 'Sort results';
    if (mode === 'default') return { text: `Sort: ${label} ▾`, title, disabled: sortless, direction: null };

    if (sortless) {
        return { text: `Sort: ${label} ▾`, title, disabled: true, direction: { title, reversed, disabled: true } };
    }

    if (!isSortModeAvailable(mode, scope)) {
        // The results use another order, which the direction of the picked sort does not apply to.
        const substitute = (text: string, reason: string, order: string): SortView => ({
            text: `Sort: ${text} ▾`,
            title: reason,
            disabled: false,
            direction: { title: order, reversed: false, disabled: true }
        });
        const byTime = 'From the start of the video';
        if (mode === 'videoTime') {
            return scope.filter === 'timestamp'
                ? substitute('By time', VIDEO_TIME_REASON, byTime)
                : substitute('Date (no video time here)', VIDEO_TIME_REASON, DIRECTIONS.date[0]);
        }
        const missing = mode === 'likes' ? 'likes' : 'replies';
        return substitute(
            `By time (no ${missing} here)`,
            `Chat and transcript have no ${missing}, so they stay in time order`,
            byTime
        );
    }

    const [current, other] = reversed ? [...DIRECTIONS[mode]].reverse() : DIRECTIONS[mode];
    return {
        text: `Sort: ${label} ▾`,
        title,
        disabled: false,
        direction: { title: `${current}. Click for ${other.toLowerCase()}`, reversed, disabled: false }
    };
}

/**
 * Search to run after the sort changes: `{ param }` re-runs (no param = no filter), `null` runs nothing.
 * A picked sort needs something to order, so with neither filter nor query it lists everything ("All").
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
    if (mode !== 'default' && filterParam?.likes) return { param: { sortFirst: true } };
    if (filterParam || hasQuery) return { param: filterParam };
    if (mode !== 'default') return { param: { sortFirst: true } };
    return lastRun ? { param: lastRun.param } : null;
}

export interface SortDropdownDeps {
    getSort: () => ResultSort;
    /** Scope of the results on screen: drives the button. */
    getShownScope: () => SortScope;
    /** Scope the next run would have: drives which menu items can be picked. */
    getNextScope: () => SortScope;
    onSelect: (mode: SortMode) => void;
    onToggleDirection: () => void;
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

    const directionButton = document.createElement('button');
    directionButton.id = 'ycs_sort_direction';
    directionButton.type = 'button';
    directionButton.className = 'ycs-btn-search ycs-title ycs-sort-btn--active';

    wrap.append(button, directionButton, menu);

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
            const active = mode === deps.getSort().mode;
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

    directionButton.addEventListener('click', () => {
        deps.closeAllDropdowns();
        deps.onToggleDirection();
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

        const onDirection = directionButton.contains(event.target as Node);
        if (!onDirection && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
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
        const sort = deps.getSort();
        const isDefault = sort.mode === 'default';
        const view = describeSort(sort, deps.getShownScope());
        button.textContent = view.text;
        button.title = view.title;
        button.disabled = view.disabled;
        // Not `.ycs_btn_active`: that class marks the one active filter and is looked up globally.
        button.classList.toggle('ycs-sort-btn--active', !isDefault);

        directionButton.hidden = !view.direction;
        if (view.direction) {
            directionButton.innerHTML = view.direction.reversed ? iconSortUp() : iconSortDown();
            directionButton.title = view.direction.title;
            directionButton.setAttribute('aria-label', view.direction.title);
            directionButton.disabled = view.direction.disabled;
        }

        if (view.disabled) deps.setMenuVisibility(menu, false);
        if (isOpen()) syncMenu();
        setSortDirectionVisible(isDefault);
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
            if (!wrap.isConnected && deps.getSort().mode !== 'default') {
                deps.onDisabled();
            } else {
                sync();
            }
        },
        sync
    };
}
