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
import type { CommentItem, ICommentsFuseResult, IParamSearch } from '../../utils/interfaces/i_types';
import { getComments } from '../state';
import type { WebResourcesState } from '../state';
import type { SearchContext } from './types';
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

function getPublishedAtMs(entry: ICommentsFuseResult): number | undefined {
    return (entry.item as CommentItem | undefined)?.commentRenderer?.publishedAtMs;
}

/**
 * Sort by `_index` (load order) unless `preferPublishedAtOrder` is set AND the first item
 * carries `publishedAtMs`. `publishedAtMs` is populated for every YouTube Data API-sourced
 * comment (both Instant `searchTerms` results and a full "Enable" Data API archive load — see
 * `transformApiCommentToRenderer`), so presence alone cannot distinguish the two. Callers must
 * opt in explicitly: only the instant local filter pipeline (complete session) passes `true` —
 * `runSearch`'s general path (Innertube or Data-API full archive) never does, so full-archive
 * ordering is unchanged regardless of data source.
 */
function sortByLoadOrderOrPublishedDate(list: ICommentsFuseResult[], preferPublishedAtOrder: boolean): void {
    if (preferPublishedAtOrder && typeof getPublishedAtMs(list[0]) === 'number') {
        list.sort((a, b) => (getPublishedAtMs(b) ?? 0) - (getPublishedAtMs(a) ?? 0));
    } else {
        list.sort((a, b) => (a.refIndex || 0) - (b.refIndex || 0));
    }
}

/**
 * Core search pipeline over an explicit comments array — extracted so the instant local
 * filter pipeline (complete instant session) can reuse it without a full WebResourcesState.
 *
 * `preferPublishedAtOrder` scopes the Data-API date-order fix (see `sortByLoadOrderOrPublishedDate`)
 * to the instant local pipeline only; defaults to `false` for the general `runSearch` path.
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

    const updateButtonState = (id: string, order: 'newest' | 'oldest', title: string, label?: string): void => {
        buttonStates[id] = {
            order,
            title,
            label
        };
    };

    if (param.likes) {
        const agg = applyFilters(comments, [createLikesFilter({})]);
        resultSearch = applyTextMatches(
            agg.items.map((item) => ({ item, refIndex: (item as any)?._index ?? 0 })),
            matches
        );
        resultSearch.sort((a, b) => {
            const likesA = (a.item as any)?.commentRenderer?.likesForSort || 0;
            const likesB = (b.item as any)?.commentRenderer?.likesForSort || 0;
            if (likesB !== likesA) return likesB - likesA;
            return (a.refIndex || 0) - (b.refIndex || 0);
        });
    } else if (param.images) {
        const agg = applyFilters(comments, [createImagesFilter(true)]);
        resultSearch = applyTextMatches(
            agg.items.map((item) => ({ item, refIndex: (item as any)?._index ?? 0 })),
            matches
        );
        if (resultSearch.length > 0) {
            sortByLoadOrderOrPublishedDate(resultSearch, preferPublishedAtOrder);

            let sortOrder = param.sortOrder ?? context.sortOrders.comments['ycs_btn_images'];
            if (sortOrder === undefined && trimmedQuery) {
                resultSearch = searchWithinSubset(resultSearch, options, trimmedQuery);
                sortOrder = 'newest';
            }

            const resolvedOrder = ensureSortOrder(sortOrder);
            if (resolvedOrder === 'oldest') {
                resultSearch = Array.from(resultSearch).reverse();
            }

            updateButtonState(
                'ycs_btn_images',
                resolvedOrder,
                resolvedOrder === 'oldest' ? 'Shows images in comments (Oldest)' : 'Shows images in comments (Newest)'
            );
        }
    } else if (param.links) {
        const agg = applyFilters(comments, [createLinksFilter(true)]);
        resultSearch = applyTextMatches(
            agg.items.map((item) => ({ item, refIndex: (item as any)?._index ?? 0 })),
            matches
        );

        if (resultSearch.length > 0) {
            sortByLoadOrderOrPublishedDate(resultSearch, preferPublishedAtOrder);

            let sortOrder = param.sortOrder ?? context.sortOrders.comments['ycs_btn_links'];
            if (sortOrder === undefined && trimmedQuery) {
                resultSearch = searchWithinSubset(resultSearch, options, trimmedQuery);
                sortOrder = 'newest';
            }

            const resolvedOrder = ensureSortOrder(sortOrder);
            if (resolvedOrder === 'oldest') {
                resultSearch = Array.from(resultSearch).reverse();
            }

            updateButtonState(
                'ycs_btn_links',
                resolvedOrder,
                resolvedOrder === 'oldest'
                    ? 'Shows links in comments, replies, chat, video transcript (Oldest)'
                    : 'Shows links in comments, replies, chat, video transcript (Newest)',
                'Links'
            );
        }
    } else if (param.members) {
        const agg = applyFilters(comments, [createMemberFilter(true)]);
        resultSearch = applyTextMatches(
            agg.items.map((item) => ({ item, refIndex: (item as any)?._index ?? 0 })),
            matches
        );

        if (resultSearch.length > 0) {
            resultSearch.sort((a, b) => (a.refIndex || 0) - (b.refIndex || 0));

            const resolvedOrder = ensureSortOrder(param.sortOrder ?? context.sortOrders.comments['ycs_btn_members']);
            if (resolvedOrder === 'oldest') {
                resultSearch = Array.from(resultSearch).reverse();
            }

            updateButtonState(
                'ycs_btn_members',
                resolvedOrder,
                resolvedOrder === 'oldest'
                    ? 'Show comments, replies, chat from channel members (Oldest)'
                    : 'Show comments, replies, chat from channel members (Newest)',
                'Members'
            );
        }
    } else if (param.donated) {
        const agg = applyFilters(comments, [createDonatedFilter(true)]);
        resultSearch = applyTextMatches(
            agg.items.map((item) => ({ item, refIndex: (item as any)?._index ?? 0 })),
            matches
        );

        if (resultSearch.length > 0) {
            resultSearch.sort((a, b) => (a.refIndex || 0) - (b.refIndex || 0));

            const resolvedOrder = ensureSortOrder(param.sortOrder ?? context.sortOrders.comments['ycs_btn_donated']);
            if (resolvedOrder === 'oldest') {
                resultSearch = Array.from(resultSearch).reverse();
            }

            updateButtonState(
                'ycs_btn_donated',
                resolvedOrder,
                resolvedOrder === 'oldest'
                    ? 'Show comments from users who have donated (Oldest)'
                    : 'Show comments from users who have donated (Newest)',
                'Donated'
            );
        }
    } else if (param.replied) {
        const agg = applyFilters(comments, [createRepliesFilter({ min: 1 })]);
        resultSearch = applyTextMatches(
            agg.items.map((item) => ({ item, refIndex: (item as any)?._index ?? 0 })),
            matches
        );
        resultSearch.sort((a, b) => {
            const repliedA = (a.item as any)?.commentRenderer?.repliedForSort || 0;
            const repliedB = (b.item as any)?.commentRenderer?.repliedForSort || 0;
            if (repliedB !== repliedA) return repliedB - repliedA;
            return (a.refIndex || 0) - (b.refIndex || 0);
        });
    } else if (param.author) {
        const agg = applyFilters(comments, [createChannelOwnerFilter(true)]);
        resultSearch = applyTextMatches(
            agg.items.map((item) => ({ item, refIndex: (item as any)?._index ?? 0 })),
            matches
        );

        if (resultSearch.length > 0) {
            resultSearch.sort((a, b) => (a.refIndex || 0) - (b.refIndex || 0));

            const resolvedOrder = ensureSortOrder(param.sortOrder ?? context.sortOrders.comments['ycs_btn_author']);
            if (resolvedOrder === 'oldest') {
                resultSearch = Array.from(resultSearch).reverse();
            }

            updateButtonState(
                'ycs_btn_author',
                resolvedOrder,
                resolvedOrder === 'oldest'
                    ? 'Show comments, replies, chat from the author (Oldest)'
                    : 'Show comments, replies, chat from the author (Newest)',
                'Author'
            );
        }
    } else if (param.heart) {
        const agg = applyFilters(comments, [createCreatorHeartFilter(true)]);
        resultSearch = applyTextMatches(
            agg.items.map((item) => ({ item, refIndex: (item as any)?._index ?? 0 })),
            matches
        );

        if (resultSearch.length > 0) {
            resultSearch.sort((a, b) => (a.refIndex || 0) - (b.refIndex || 0));

            const resolvedOrder = ensureSortOrder(param.sortOrder ?? context.sortOrders.comments['ycs_btn_heart']);
            if (resolvedOrder === 'oldest') {
                resultSearch = Array.from(resultSearch).reverse();
            }

            updateButtonState(
                'ycs_btn_heart',
                resolvedOrder,
                resolvedOrder === 'oldest'
                    ? 'Show comments and replies that the author likes (Oldest)'
                    : 'Show comments and replies that the author likes (Newest)'
            );
        }
    } else if (param.verified) {
        const agg = applyFilters(comments, [createVerifiedFilter(true)]);
        resultSearch = applyTextMatches(
            agg.items.map((item) => ({ item, refIndex: (item as any)?._index ?? 0 })),
            matches
        );

        if (resultSearch.length > 0) {
            resultSearch.sort((a, b) => (a.refIndex || 0) - (b.refIndex || 0));

            const resolvedOrder = ensureSortOrder(param.sortOrder ?? context.sortOrders.comments['ycs_btn_verified']);
            if (resolvedOrder === 'oldest') {
                resultSearch = Array.from(resultSearch).reverse();
            }

            updateButtonState(
                'ycs_btn_verified',
                resolvedOrder,
                resolvedOrder === 'oldest'
                    ? 'Show comments, replies and chat from verified authors (Oldest)'
                    : 'Show comments, replies and chat from verified authors (Newest)'
            );
        }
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
    } else if (param.timestamp) {
        const agg = applyFilters(comments, [createTimelineFilter(true)]);
        resultSearch = applyTextMatches(
            agg.items.map((item) => ({ item, refIndex: (item as any)?._index ?? 0 })),
            matches
        );

        if (resultSearch.length > 0) {
            if (GlobalStore?.sortTimestamp === true) {
                resultSearch.sort((a, b) => {
                    const getFirstTimestamp = (item: any): number => {
                        const runs = item.commentRenderer?.contentText?.runs;
                        if (runs && runs.length > 0) {
                            for (const run of runs) {
                                if (run.navigationEndpoint?.watchEndpoint?.startTimeSeconds >= 0) {
                                    return run.navigationEndpoint.watchEndpoint.startTimeSeconds * 1000;
                                }
                            }
                        }
                        return 0;
                    };
                    return getFirstTimestamp(a.item) - getFirstTimestamp(b.item);
                });
            } else {
                sortByLoadOrderOrPublishedDate(resultSearch, preferPublishedAtOrder);
            }

            const resolvedOrder = ensureSortOrder(param.sortOrder ?? context.sortOrders.comments['ycs_btn_timestamps']);
            if (resolvedOrder === 'oldest') {
                resultSearch = Array.from(resultSearch).reverse();
            }

            updateButtonState(
                'ycs_btn_timestamps',
                resolvedOrder,
                resolvedOrder === 'oldest'
                    ? 'Show comments, replies, chat with time stamps (Oldest)'
                    : 'Show comments, replies, chat with time stamps (Newest)',
                'Time stamps'
            );
        }
    } else if (param.sortFirst) {
        const newest = filterNewestFirst(comments) || [];
        resultSearch = applyTextMatches(newest, matches);

        if (resultSearch.length > 0) {
            // Instant (Data API) results carry publishedAtMs and are relevance-ordered, not
            // load-ordered; sort by actual publish date when present. See
            // sortByLoadOrderOrPublishedDate for why this only applies when preferPublishedAtOrder
            // is set (instant local pipeline), not to the general full-archive runSearch path.
            sortByLoadOrderOrPublishedDate(resultSearch, preferPublishedAtOrder);

            const resolvedOrder = ensureSortOrder(param.sortOrder ?? context.sortOrders.comments['ycs_btn_sort_first']);
            if (resolvedOrder === 'oldest') {
                resultSearch = Array.from(resultSearch).reverse();
            }

            updateButtonState(
                'ycs_btn_sort_first',
                resolvedOrder,
                resolvedOrder === 'oldest'
                    ? 'Show all comments, chat, video transcript sorted by date (Oldest)'
                    : 'Show all comments, chat, video transcript sorted by date (Newest)',
                'All'
            );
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
