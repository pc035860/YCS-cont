import Fuse from '../../../../node_modules/fuse.js/dist/fuse.js';

import { buildKeysSignature, buildOptionsSignature, cloneFuseOptions } from './fuseCacheUtils';

import { getRandomComment } from '../../utils/dom';
import { filterNewestFirst } from '../../utils/filters/comments';
import { applyFilters } from '../../utils/filters/engine';
import {
    createLikesFilter,
    createRepliesFilter,
    createVerifiedFilter,
    createMemberFilter,
    createCreatorHeartFilter,
    createLinksFilter,
    createImagesFilter,
    createTimelineFilter,
    createDonatedFilter,
    createChannelOwnerFilter
} from '../../utils/filters/commentsAgg';
import type { FilterConfig } from '../../utils/filters/types';
import type { CommentItem, ICommentsFuseResult, IParamSearch } from '../../utils/interfaces/i_types';
import { getComments } from '../state';
import type { WebResourcesState } from '../state';
import { sortComments } from './resultSort';
import type { SearchContext, SortOrder } from './types';
import { GlobalStore } from '../../utils/common';

export interface SearchButtonState {
    order?: 'newest' | 'oldest';
    title?: string;
    label?: string;
    dataset?: Record<string, string>;
}

export interface CommentsSearchResult {
    results: ICommentsFuseResult[];
    total: number;
    summary: string;
    query: string;
    buttonStates: Record<string, SearchButtonState>;
}

// Fuse cache keyed by data reference, length, and key signature.
interface FuseCache {
    instance: Fuse<any>;
    dataRef: any[];
    dataLength: number;
    keysSig: string;
    optionsSig: string;
}

let fuseCache: FuseCache | null = null;

function getFuseInstance(base: any[], options: Fuse.IFuseOptions<any>): Fuse<any> {
    const keysSig = buildKeysSignature(options.keys);
    const optionsSig = buildOptionsSignature(options);
    if (
        fuseCache &&
        fuseCache.dataRef === base &&
        fuseCache.dataLength === base.length &&
        fuseCache.keysSig === keysSig &&
        fuseCache.optionsSig === optionsSig
    ) {
        return fuseCache.instance;
    }

    const instance = new Fuse(base, options);
    fuseCache = { instance, dataRef: base, dataLength: base.length, keysSig, optionsSig };
    return instance;
}

export function clearCommentsFuseCache(): void {
    fuseCache = null;
}

function mapFuseResults(raw: readonly Fuse.FuseResult<any>[]): ICommentsFuseResult[] {
    return raw.map((result) => ({
        item: result.item,
        refIndex: (result.item as any)?._index ?? result.refIndex ?? 0,
        score: result.score
    }));
}

function applyTextMatches(results: ICommentsFuseResult[], matches: Set<any> | null): ICommentsFuseResult[] {
    if (!matches) {
        return results;
    }

    return results.filter((entry) => matches.has(entry.item));
}

function ensureSortOrder(order?: 'newest' | 'oldest'): 'newest' | 'oldest' {
    return order === 'oldest' ? 'oldest' : 'newest';
}

function searchWithinSubset(
    subset: ICommentsFuseResult[],
    options: Fuse.IFuseOptions<any>,
    query: string
): ICommentsFuseResult[] {
    if (!query.trim()) {
        return subset;
    }

    const base = subset.map((entry) => entry.item);
    const fuse = new Fuse(base, options);
    return mapFuseResults(fuse.search(query.trim())) as ICommentsFuseResult[];
}

export function runSearch(
    query: string,
    filters: IParamSearch | undefined,
    state: WebResourcesState,
    context: SearchContext
): CommentsSearchResult {
    return runSearchOnComments(query, filters, getComments(state), context);
}

interface SortableFilter {
    param: keyof IParamSearch;
    buttonId: string;
    /** Button tooltip without its "(Newest)" / "(Oldest)" suffix. */
    title: string;
    label?: string;
    /** Left out for `sortFirst`, which selects top-level comments instead of running a filter. */
    filter?: FilterConfig;
}

/** Filters whose button toggles newest/oldest, in the order `runSearchOnComments` checks them. */
const SORTABLE_FILTERS: SortableFilter[] = [
    {
        param: 'images',
        buttonId: 'ycs_btn_images',
        title: 'Shows images in comments',
        filter: createImagesFilter(true)
    },
    {
        param: 'links',
        buttonId: 'ycs_btn_links',
        title: 'Shows links in comments, replies, chat, video transcript',
        label: 'Links',
        filter: createLinksFilter(true)
    },
    {
        param: 'members',
        buttonId: 'ycs_btn_members',
        title: 'Show comments, replies, chat from channel members',
        label: 'Members',
        filter: createMemberFilter(true)
    },
    {
        param: 'donated',
        buttonId: 'ycs_btn_donated',
        title: 'Show comments from users who have donated',
        label: 'Donated',
        filter: createDonatedFilter(true)
    },
    {
        param: 'author',
        buttonId: 'ycs_btn_author',
        title: 'Show comments, replies, chat from the author',
        label: 'Author',
        filter: createChannelOwnerFilter(true)
    },
    {
        param: 'heart',
        buttonId: 'ycs_btn_heart',
        title: 'Show comments and replies that the author likes',
        filter: createCreatorHeartFilter(true)
    },
    {
        param: 'verified',
        buttonId: 'ycs_btn_verified',
        title: 'Show comments, replies and chat from verified authors',
        filter: createVerifiedFilter(true)
    },
    {
        param: 'timestamp',
        buttonId: 'ycs_btn_timestamps',
        title: 'Show comments, replies, chat with time stamps',
        label: 'Time stamps',
        filter: createTimelineFilter(true)
    },
    {
        param: 'sortFirst',
        buttonId: 'ycs_btn_sort_first',
        title: 'Show all comments, chat, video transcript sorted by date',
        label: 'All'
    }
];

function getFirstTimestamp(entry: ICommentsFuseResult): number {
    const runs = (entry.item as any).commentRenderer?.contentText?.runs ?? [];
    for (const run of runs) {
        if (run.navigationEndpoint?.watchEndpoint?.startTimeSeconds >= 0) {
            return run.navigationEndpoint.watchEndpoint.startTimeSeconds * 1000;
        }
    }
    return 0;
}

/**
 * Core search pipeline over an explicit comments array — extracted so the instant local
 * filter pipeline (complete instant session) can reuse it without a full WebResourcesState.
 *
 * `preferPublishedAtOrder` scopes the Data-API date-order fix (see `sortComments`) to the instant
 * local pipeline only; defaults to `false` for the general `runSearch` path.
 */
export function runSearchOnComments(
    query: string,
    filters: IParamSearch | undefined,
    comments: CommentItem[],
    context: SearchContext,
    pipelineOptions?: { preferPublishedAtOrder?: boolean }
): CommentsSearchResult {
    const preferPublishedAtOrder = pipelineOptions?.preferPublishedAtOrder === true;
    const trimmedQuery = query?.trim?.() ?? '';

    if (!comments || comments.length === 0) {
        return {
            results: [],
            total: 0,
            summary: '(Comments) Found: 0',
            query: trimmedQuery,
            buttonStates: {}
        };
    }

    let fuseOptions = cloneFuseOptions();
    let fuseKeys = ['commentRenderer.authorText.simpleText', 'commentRenderer.contentText.fullText'];

    if (context.extendedSearch.enabled) {
        fuseOptions = cloneFuseOptions();
        fuseOptions.useExtendedSearch = true;

        if (context.extendedSearch.title) {
            fuseKeys = ['commentRenderer.authorText.simpleText'];
        }

        if (context.extendedSearch.main) {
            fuseKeys = ['commentRenderer.contentText.fullText'];
        }
    }

    const options: Fuse.IFuseOptions<any> = {
        ...fuseOptions,
        keys: fuseKeys
    };

    const matches: Set<any> | null = trimmedQuery
        ? new Set(
              getFuseInstance(comments, options)
                  .search(trimmedQuery)
                  .map((result) => result.item)
          )
        : null;

    const param = filters ?? {};
    const buttonStates: Record<string, SearchButtonState> = {};
    let resultSearch: ICommentsFuseResult[] = [];

    const sortMode = context.sortMode ?? 'default';
    const sortOptions = { preferPublishedAtOrder };

    const filterComments = (filter: FilterConfig): ICommentsFuseResult[] =>
        applyTextMatches(
            applyFilters(comments, [filter]).items.map((item) => ({
                item: item as CommentItem,
                refIndex: item._index ?? 0
            })),
            matches
        );

    /** Order set by a sortable filter's own newest/oldest toggle (Sort dropdown on Default). */
    const sortByButton = (list: ICommentsFuseResult[], { param: key, buttonId }: SortableFilter): typeof list => {
        const order: SortOrder | undefined = param.sortOrder ?? context.sortOrders.comments[buttonId];

        if (key === 'timestamp' && GlobalStore?.sortTimestamp === true) {
            const byVideoTime = [...list].sort((a, b) => getFirstTimestamp(a) - getFirstTimestamp(b));
            return order === 'oldest' ? byVideoTime.reverse() : byVideoTime;
        }

        const sorted = sortComments(list, ensureSortOrder(order), sortOptions);
        const useRelevance = order === undefined && trimmedQuery && (key === 'images' || key === 'links');
        return useRelevance ? searchWithinSubset(sorted, options, trimmedQuery) : sorted;
    };

    const sortableFilter = SORTABLE_FILTERS.find(({ param: key }) => param[key]);

    if (param.likes) {
        resultSearch = sortComments(filterComments(createLikesFilter({})), 'likes');
    } else if (param.replied) {
        resultSearch = sortComments(filterComments(createRepliesFilter({ min: 1 })), 'replies');
    } else if (param.random) {
        if (trimmedQuery) {
            const subset = Array.from(matches ?? []);
            if (subset.length > 0) {
                const pick = subset[Math.floor(Math.random() * subset.length)];
                resultSearch = [
                    {
                        item: pick,
                        refIndex: (pick as any)?._index ?? 0
                    }
                ];
            } else {
                resultSearch = [];
            }
        } else {
            resultSearch = getRandomComment(comments) as ICommentsFuseResult[];
        }
    } else if (sortableFilter) {
        const { buttonId, title, label, filter } = sortableFilter;
        const filtered = filter ? filterComments(filter) : applyTextMatches(filterNewestFirst(comments) || [], matches);

        if (sortMode !== 'default') {
            // The button keeps its own newest/oldest state for when the dropdown returns to Default.
            resultSearch = sortComments(filtered, sortMode, sortOptions);
        } else if (filtered.length > 0) {
            resultSearch = sortByButton(filtered, sortableFilter);
            const order = ensureSortOrder(param.sortOrder ?? context.sortOrders.comments[buttonId]);
            buttonStates[buttonId] = { order, title: `${title} (${order === 'oldest' ? 'Oldest' : 'Newest'})`, label };
        }
    } else {
        if (trimmedQuery) {
            const fuse = getFuseInstance(comments, options);
            resultSearch = mapFuseResults(fuse.search(trimmedQuery));
        } else {
            // Handle empty query by returning all results
            resultSearch = comments.map((item, index) => ({
                item,
                refIndex: index,
                score: 0
            }));
        }

        if (sortMode !== 'default') {
            resultSearch = sortComments(resultSearch, sortMode, sortOptions);
        }
    }

    // Deduplicate search results by commentId
    const seenCommentIds = new Set<string>();
    const uniqueResults: ICommentsFuseResult[] = [];
    for (const result of resultSearch) {
        const commentId = (result.item as any)?.commentRenderer?.commentId;
        if (commentId) {
            if (!seenCommentIds.has(commentId)) {
                seenCommentIds.add(commentId);
                uniqueResults.push(result);
            }
        } else {
            // Keep items without commentId (should happen rarely, if ever)
            uniqueResults.push(result);
        }
    }

    return {
        results: uniqueResults,
        total: uniqueResults.length,
        summary: `(Comments) Found: ${uniqueResults.length}`,
        query: trimmedQuery,
        buttonStates
    };
}
