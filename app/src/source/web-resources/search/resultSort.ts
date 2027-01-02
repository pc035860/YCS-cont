import { readLikeCount, readReplyCount } from '../../utils/filters/engine';
import type {
    ChatItem,
    CommentItem,
    CommentRun,
    ICommentsFuseResult,
    IParamSearch
} from '../../utils/interfaces/i_types';

/** What the Sort dropdown orders by. `default` leaves ordering to the filter buttons and text search. */
export type SortMode = 'default' | 'date' | 'videoTime' | 'likes' | 'replies' | 'length';

export interface ResultSort {
    mode: SortMode;
    /** Against the mode's own direction: newest, earliest video time, most or longest first. */
    reversed: boolean;
}

export const DEFAULT_SORT: ResultSort = { mode: 'default', reversed: false };

export type ResultSource = 'comments' | 'chat' | 'transcript';

/** Chat messages and transcript cues carry no like or reply counts, and no video time mentioned in a comment. */
export function isSortSupported(source: ResultSource, mode: SortMode): boolean {
    return source === 'comments' || (mode !== 'likes' && mode !== 'replies' && mode !== 'videoTime');
}

/** Sort that a search with these filters really uses: only the Time stamps filter guarantees a video time. */
export function resolveSort(sort: ResultSort, filters?: IParamSearch): ResultSort {
    return sort.mode === 'videoTime' && !filters?.timestamp ? { mode: 'date', reversed: false } : sort;
}

function countCharacters(text: unknown): number {
    return typeof text === 'string' ? Array.from(text.trim()).length : 0;
}

/** Sort a copy by key. Equal keys keep their incoming order; entries without a key go last either way. */
function sortByKey<T>(list: T[], direction: 'asc' | 'desc', keyOf: (entry: T) => number | undefined): T[] {
    const sign = direction === 'asc' ? 1 : -1;
    return list
        .map((entry) => ({ entry, key: keyOf(entry) }))
        .sort((a, b) => {
            if (a.key === undefined || b.key === undefined) {
                return Number(a.key === undefined) - Number(b.key === undefined);
            }
            return sign * (a.key - b.key);
        })
        .map(({ entry }) => entry);
}

function getCommentRenderer(entry: ICommentsFuseResult): CommentItem['commentRenderer'] | undefined {
    return (entry.item as CommentItem | undefined)?.commentRenderer;
}

function getCommentLength(entry: ICommentsFuseResult): number {
    const content = getCommentRenderer(entry)?.contentText;
    return countCharacters(content?.fullText ?? content?.runs?.map((run) => run?.text ?? '').join(''));
}

function getRunSeconds(run: CommentRun): number {
    return Number(run.navigationEndpoint?.watchEndpoint?.startTimeSeconds ?? -1);
}

/** First video time linked in a comment, in ms, as the `sortTimestamp` option orders it. */
export function getFirstTimestamp(entry: ICommentsFuseResult): number {
    const run = getCommentRenderer(entry)?.contentText?.runs?.find((candidate) => getRunSeconds(candidate) >= 0);
    return run ? getRunSeconds(run) * 1000 : 0;
}

const ZERO_CLOCK_TEXT = /^\s*0+(?::00){1,2}\s*$/;
/** Link text with a zero time ("?t=0", "&t=0s"); the Data API keeps "&amp;" in it. */
const ZERO_TIME_LINK = /(?:[?&#]|&amp;)(?:t|start)=0[0hms]*(?!\w)/;

/**
 * First video time a comment mentions, in ms. 0 needs a look at the text, because the loaders don't tell it
 * from a link without a time: Innertube comments store both as 0 seconds, the Data API returns "0:00" as a
 * link with no time in it.
 */
function getMentionedVideoTime(entry: ICommentsFuseResult): number | undefined {
    const run = getCommentRenderer(entry)?.contentText?.runs?.find((candidate) => {
        const seconds = getRunSeconds(candidate);
        if (seconds > 0) return true;
        const text = candidate.text ?? '';
        const isZeroClock = !!candidate.navigationEndpoint && ZERO_CLOCK_TEXT.test(text);
        return isZeroClock || (seconds === 0 && ZERO_TIME_LINK.test(text));
    });
    return run && Math.max(getRunSeconds(run), 0) * 1000;
}

/**
 * Newest first: by `_index` (load order) unless `preferPublishedAtOrder` is set AND the first item
 * carries `publishedAtMs`. `publishedAtMs` is populated for every YouTube Data API-sourced
 * comment (both Instant `searchTerms` results and a full "Enable" Data API archive load — see
 * `transformApiCommentToRenderer`), so presence alone cannot distinguish the two. Callers must
 * opt in explicitly: only the instant pipelines pass `true` — `runSearch`'s general path
 * (Innertube or Data-API full archive) never does, so full-archive ordering is unchanged
 * regardless of data source.
 */
function sortCommentsNewestFirst(list: ICommentsFuseResult[], preferPublishedAtOrder: boolean): ICommentsFuseResult[] {
    const usePublishedAt =
        preferPublishedAtOrder && list.length > 0 && typeof getCommentRenderer(list[0])?.publishedAtMs === 'number';

    return usePublishedAt
        ? sortByKey(list, 'desc', (entry) => getCommentRenderer(entry)?.publishedAtMs ?? 0)
        : sortByKey(list, 'asc', (entry) => entry.refIndex || 0);
}

/** Single ordering step for comment results; ties stay newest first in both directions. Returns a new array. */
export function sortComments(
    list: ICommentsFuseResult[],
    { mode, reversed }: ResultSort,
    options?: { preferPublishedAtOrder?: boolean }
): ICommentsFuseResult[] {
    const newestFirst = sortCommentsNewestFirst(list, options?.preferPublishedAtOrder === true);
    const highestFirst = reversed ? 'asc' : 'desc';

    switch (mode) {
        case 'videoTime':
            return sortByKey(newestFirst, reversed ? 'desc' : 'asc', getMentionedVideoTime);
        case 'likes':
            return sortByKey(newestFirst, highestFirst, (entry) => readLikeCount(getCommentRenderer(entry)));
        case 'replies':
            return sortByKey(newestFirst, highestFirst, (entry) => readReplyCount(getCommentRenderer(entry)));
        case 'length':
            return sortByKey(newestFirst, highestFirst, getCommentLength);
        default:
            return reversed ? newestFirst.reverse() : newestFirst;
    }
}

/**
 * Order time-based results (chat, transcript) for a picked sort. Here "newest" means latest in the
 * stream first. The filter buttons' own "(Newest)" state shows these two sources from the start of
 * the video instead; that order is also what an unsupported sort keeps, in both directions.
 */
function sortTimedResults<T extends ICommentsFuseResult<any>>(
    list: T[],
    { mode, reversed }: ResultSort,
    timeOf: (entry: T) => number,
    textOf: (entry: T) => unknown
): T[] {
    if (mode === 'length') {
        const latestFirst = sortByKey(list, 'desc', timeOf);
        return sortByKey(latestFirst, reversed ? 'asc' : 'desc', (entry) => countCharacters(textOf(entry)));
    }
    return sortByKey(list, mode === 'date' && !reversed ? 'desc' : 'asc', timeOf);
}

function getChatRenderer(entry: ICommentsFuseResult<ChatItem>): Record<string, any> | undefined {
    return entry.item?.replayChatItemAction?.actions?.[0]?.addChatItemAction?.item?.liveChatTextMessageRenderer;
}

export function sortChatResults(
    list: ICommentsFuseResult<ChatItem>[],
    sort: ResultSort
): ICommentsFuseResult<ChatItem>[] {
    return sortTimedResults(
        list,
        sort,
        (entry) => Number(getChatRenderer(entry)?.timestampUsec) || entry.refIndex || 0,
        (entry) => getChatRenderer(entry)?.message?.fullText
    );
}

export function sortTranscriptResults(list: ICommentsFuseResult[], sort: ResultSort): ICommentsFuseResult[] {
    const cueOf = (entry: ICommentsFuseResult): any =>
        (entry.item as any)?.transcriptCueGroupRenderer?.cues?.[0]?.transcriptCueRenderer;
    return sortTimedResults(
        list,
        sort,
        (entry) => Number(cueOf(entry)?.startOffsetMs) || 0,
        (entry) => cueOf(entry)?.cue?.simpleText
    );
}
