import { iconSortDown, iconSortUp } from '../../utils/icons';
import type { IParamSearch, ISelectedSearch } from '../../utils/interfaces/i_types';
import { resetSearchCounts } from '../state';
import type { WebResourcesState } from '../state';
import { options } from '../../config/options';
import { mergeFilterButtonsWithDefaults } from '../../config/filterButtons';

export type FilterParamKey = Exclude<keyof IParamSearch, 'sortOrder'>;

export interface FilterButtonConfig {
    elementId: string;
    param: FilterParamKey;
    supportsSort?: boolean;
    searchType?: ISelectedSearch;
}

export const FILTER_BUTTONS: FilterButtonConfig[] = [
    { elementId: 'ycs_btn_timestamps', param: 'timestamp', supportsSort: true },
    { elementId: 'ycs_btn_timestamp_viz', param: 'timestampViz' },
    { elementId: 'ycs_btn_author', param: 'author', supportsSort: true },
    { elementId: 'ycs_btn_heart', param: 'heart', supportsSort: true },
    { elementId: 'ycs_btn_verified', param: 'verified', supportsSort: true },
    { elementId: 'ycs_btn_links', param: 'links', supportsSort: true },
    { elementId: 'ycs_btn_images', param: 'images', supportsSort: true },
    { elementId: 'ycs_btn_likes', param: 'likes' },
    { elementId: 'ycs_btn_replied_comments', param: 'replied' },
    { elementId: 'ycs_btn_members', param: 'members', supportsSort: true },
    { elementId: 'ycs_btn_donated', param: 'donated', supportsSort: true },
    { elementId: 'ycs_btn_random', param: 'random' },
    { elementId: 'ycs_btn_sort_first', param: 'sortFirst', supportsSort: true },
    { elementId: 'ycs_btn_quick_chat', param: 'quickChat', supportsSort: true, searchType: 'chat' },
    { elementId: 'ycs_btn_quick_transcript', param: 'quickTranscript', supportsSort: true, searchType: 'video' }
];

/** Re-clicking these never removes them: a new random pick, the chart, and All, which filters nothing out. */
const KEPT_ON_RECLICK: FilterParamKey[] = ['random', 'timestampViz', 'sortFirst'];

export interface RegisterFilterButtonsOptions {
    state: {
        get(): WebResourcesState;
        set(next: WebResourcesState): void;
    };
    executeSearch(param: IParamSearch, forceType?: ISelectedSearch): void;
    setActiveFilter(param: FilterParamKey | null, element?: HTMLElement): void;
    /** True while the Sort dropdown decides the order, so re-clicking a filter must not flip its arrow. */
    isSortOverridden(): boolean;
    /** Drop the active filter but keep the picked sort: what re-clicking it does while the sort is overridden. */
    removeFilter(): void;
    buttonConfigs: FilterButtonConfig[];
}

export interface FilterButtonRegistry {
    codeToId: Record<FilterParamKey, string>;
    idToCode: Record<string, FilterParamKey>;
    sortButtonIds: string[];
}

type SortDatasetKey = 'sort' | 'sortChat' | 'sortTrp';
type SortOrder = 'newest' | 'oldest';

const SORT_DATASET_KEYS: SortDatasetKey[] = ['sort', 'sortChat', 'sortTrp'];

function extractBaseLabel(html: string): string {
    const temp = document.createElement('div');
    temp.innerHTML = html;
    // Remove all .ycs-icons elements to extract base label
    temp.querySelectorAll('.ycs-icons').forEach((el) => el.remove());
    return temp.innerHTML.trim();
}

function getCurrentSortOrder(button: HTMLElement): SortOrder {
    for (const key of SORT_DATASET_KEYS) {
        const value = button.dataset[key] as SortOrder | undefined;
        if (value === 'newest' || value === 'oldest') {
            return value;
        }
    }

    return 'newest';
}

function toggleSortDatasets(button: HTMLElement): SortOrder {
    let order: SortOrder = 'newest';

    for (const key of SORT_DATASET_KEYS) {
        const current = button.dataset[key] as SortOrder | undefined;
        if (current === 'newest' || current === 'oldest') {
            const next = current === 'newest' ? 'oldest' : 'newest';
            button.dataset[key] = next;
            order = next;
        }
    }

    return order;
}

export function updateSortIndicator(button: HTMLElement, order: SortOrder): void {
    const baseLabel = button.dataset.labelHtml ?? extractBaseLabel(button.innerHTML);
    button.dataset.labelHtml = baseLabel;

    const icon = order === 'oldest' ? iconSortUp() : iconSortDown();
    button.innerHTML = `${baseLabel} ${icon}`;
}

/** Put a sortable button back to newest-first: datasets, arrow and tooltip. */
export function resetSortButton(button: HTMLElement): void {
    for (const key of SORT_DATASET_KEYS) {
        button.dataset[key] = 'newest';
    }
    updateSortIndicator(button, 'newest');

    button.title = button.title.replace('(Oldest)', '(Newest)');
    // While instant mode degrades the button, its own title is kept here (see setDegraded).
    const nativeTitle = button.dataset.ycsNativeTitle;
    if (nativeTitle) {
        button.dataset.ycsNativeTitle = nativeTitle.replace('(Oldest)', '(Newest)');
    }
}

const SORT_TITLE_SUFFIX = / \((?:Newest|Oldest)\)$/;

/**
 * Show or hide the newest/oldest direction (arrow and tooltip suffix) on every sortable button.
 * The sort datasets keep each button's direction while it is hidden.
 */
export function setSortDirectionVisible(visible: boolean): void {
    const panel = document.getElementById('ycs-btn-panel');
    if (visible && !panel?.classList.contains('ycs-sort-overridden')) return;
    panel?.classList.toggle('ycs-sort-overridden', !visible);

    FILTER_BUTTONS.forEach(({ elementId, supportsSort }) => {
        const button = supportsSort ? document.getElementById(elementId) : null;
        if (!button) return;

        const suffix = visible ? ` (${getCurrentSortOrder(button) === 'oldest' ? 'Oldest' : 'Newest'})` : '';
        const withSuffix = (title: string): string => title.replace(SORT_TITLE_SUFFIX, '') + suffix;
        // While instant mode degrades the button, its own title is kept in the dataset (see setDegraded).
        if (button.dataset.ycsNativeTitle !== undefined) {
            button.dataset.ycsNativeTitle = withSuffix(button.dataset.ycsNativeTitle);
        } else {
            button.title = withSuffix(button.title);
        }
    });
}

export function toggleFilter(button: HTMLElement, supportsSort: boolean, wasActive: boolean): SortOrder | undefined {
    if (!supportsSort) {
        return undefined;
    }

    const order = wasActive ? toggleSortDatasets(button) : getCurrentSortOrder(button);
    updateSortIndicator(button, order);

    return order;
}

export function registerFilterButtons({
    state,
    executeSearch,
    setActiveFilter,
    isSortOverridden,
    removeFilter,
    buttonConfigs
}: RegisterFilterButtonsOptions): FilterButtonRegistry {
    const codeToId = buttonConfigs.reduce<Record<FilterParamKey, string>>(
        (acc, config) => {
            acc[config.param] = config.elementId;
            return acc;
        },
        {} as Record<FilterParamKey, string>
    );

    const idToCode = buttonConfigs.reduce<Record<string, FilterParamKey>>(
        (acc, config) => {
            acc[config.elementId] = config.param;
            return acc;
        },
        {} as Record<string, FilterParamKey>
    );

    const sortButtonIds = buttonConfigs.filter((config) => config.supportsSort).map((config) => config.elementId);

    buttonConfigs.forEach((config) => {
        const button = document.getElementById(config.elementId) as HTMLElement | null;
        if (!button) return;

        // Remove old event listeners (if they exist)
        const oldHandler = (button as any).__ycsClickHandler;
        if (oldHandler) {
            button.removeEventListener('click', oldHandler);
        }

        if (config.supportsSort) {
            SORT_DATASET_KEYS.forEach((key) => {
                const value = button.dataset[key];
                if (value !== 'newest' && value !== 'oldest') {
                    button.dataset[key] = 'newest';
                }
            });
        }

        const clickHandler = (event: Event) => {
            try {
                const currentTarget = event.currentTarget as HTMLElement;
                const wasActive = currentTarget.classList.contains('ycs_btn_active');

                if (wasActive && isSortOverridden() && !KEPT_ON_RECLICK.includes(config.param)) {
                    removeFilter();
                    return;
                }

                const sortOrder = toggleFilter(currentTarget, !!config.supportsSort, wasActive && !isSortOverridden());

                setActiveFilter(config.param, currentTarget);

                const nextState = resetSearchCounts(state.get());
                state.set(nextState);

                const searchParam: IParamSearch = { [config.param]: true } as IParamSearch;
                if (sortOrder) {
                    searchParam.sortOrder = sortOrder;
                }

                // If search type is specified, force use that type
                executeSearch(searchParam, config.searchType);
            } catch (error) {
                console.error(error);
            }
        };

        // Store event handler reference for later removal
        (button as any).__ycsClickHandler = clickHandler;
        button.addEventListener('click', clickHandler);
    });

    return {
        codeToId,
        idToCode,
        sortButtonIds
    };
}

// Generate button configurations dynamically based on user settings
function getDynamicFilterButtonConfigs(filterButtons?: Array<{ id: string; enabled: boolean }>): FilterButtonConfig[] {
    try {
        const buttonsToUse = mergeFilterButtonsWithDefaults(filterButtons, options.filterButtons);

        // Only return enabled button configurations
        const enabledButtons = buttonsToUse.filter((button: { id: string; enabled: boolean }) => button.enabled);

        return FILTER_BUTTONS.filter((config) =>
            enabledButtons.some((button: { id: string; enabled: boolean }) => button.id === config.elementId)
        );
    } catch (err) {
        console.error('Error loading filter buttons settings:', err);
        // If loading fails, use default settings
        return FILTER_BUTTONS.filter((config) =>
            options.filterButtons.some((button) => button.id === config.elementId && button.enabled)
        );
    }
}

export { getDynamicFilterButtonConfigs };
