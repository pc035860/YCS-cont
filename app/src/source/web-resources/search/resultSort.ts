import { readLikeCount, readReplyCount } from '../../utils/filters/engine';
import type { ChatItem, CommentItem, ICommentsFuseResult } from '../../utils/interfaces/i_types';

/** Order picked in the Sort dropdown. `default` leaves ordering to the filter buttons and text search. */
export type SortMode = 'default' | 'newest' | 'oldest' | 'likes' | 'replies' | 'longest';

export type ResultSource = 'comments' | 'chat' | 'transcript';

/** Chat messages and transcript cues carry no like or reply counts. */
export function isSortSupported(source: ResultSource, mode: SortMode): boolean {
    return source === 'comments' || (mode !== 'likes' && mode !== 'replies');
}

function countCharacters(text: unknown): number {
    return typeof text === 'string' ? Array.from(text.trim()).length : 0;
}

/** Sort a copy, highest key first. Equal keys keep their incoming order. */
function sortByKeyDesc<T>(list: T[], keyOf: (entry: T) => number): T[] {
    return list
        .map((entry) => ({ entry, key: keyOf(entry) }))
        .sort((a, b) => b.key - a.key)
        .map(({ entry }) => entry);
}

function getCommentRenderer(entry: ICommentsFuseResult): CommentItem['commentRenderer'] | undefined {
    return (entry.item as CommentItem | undefined)?.commentRenderer;
}

function getCommentLength(entry: ICommentsFuseResult): number {
    const content = getCommentRenderer(entry)?.contentText;
    return countCharacters(content?.fullText ?? content?.runs?.map((run) => run?.text ?? '').join(''));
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
        ? sortByKeyDesc(list, (entry) => getCommentRenderer(entry)?.publishedAtMs ?? 0)
        : sortByKeyDesc(list, (entry) => -(entry.refIndex || 0));
}

/** Single ordering step for comment results; every mode breaks ties newest first. Returns a new array. */
export function sortComments(
    list: ICommentsFuseResult[],
    mode: Exclude<SortMode, 'default'>,
    options?: { preferPublishedAtOrder?: boolean }
): ICommentsFuseResult[] {
    const newestFirst = sortCommentsNewestFirst(list, options?.preferPublishedAtOrder === true);

    switch (mode) {
        case 'oldest':
            return newestFirst.reverse();
        case 'likes':
            return sortByKeyDesc(newestFirst, (entry) => readLikeCount(getCommentRenderer(entry)));
        case 'replies':
            return sortByKeyDesc(newestFirst, (entry) => readReplyCount(getCommentRenderer(entry)));
        case 'longest':
            return sortByKeyDesc(newestFirst, getCommentLength);
        default:
            return newestFirst;
    }
}

/**
 * Order time-based results (chat, transcript) for a picked sort. Here "newest" means latest in the
 * stream first. The filter buttons' own "(Newest)" state shows these two sources from the start of
 * the video instead; that order is also what an unsupported sort keeps.
 */
function sortTimedResults<T extends ICommentsFuseResult<any>>(
    list: T[],
    mode: Exclude<SortMode, 'default'>,
    timeOf: (entry: T) => number,
    textOf: (entry: T) => unknown
): T[] {
    if (mode !== 'newest' && mode !== 'longest') return sortByKeyDesc(list, (entry) => -timeOf(entry));

    const latestFirst = sortByKeyDesc(list, timeOf);
    return mode === 'newest' ? latestFirst : sortByKeyDesc(latestFirst, (entry) => countCharacters(textOf(entry)));
}

function getChatRenderer(entry: ICommentsFuseResult<ChatItem>): Record<string, any> | undefined {
    return entry.item?.replayChatItemAction?.actions?.[0]?.addChatItemAction?.item?.liveChatTextMessageRenderer;
}

export function sortChatResults(
    list: ICommentsFuseResult<ChatItem>[],
    mode: Exclude<SortMode, 'default'>
): ICommentsFuseResult<ChatItem>[] {
    return sortTimedResults(
        list,
        mode,
        (entry) => Number(getChatRenderer(entry)?.timestampUsec) || entry.refIndex || 0,
        (entry) => getChatRenderer(entry)?.message?.fullText
    );
}

export function sortTranscriptResults(
    list: ICommentsFuseResult[],
    mode: Exclude<SortMode, 'default'>
): ICommentsFuseResult[] {
    const cueOf = (entry: ICommentsFuseResult): any =>
        (entry.item as any)?.transcriptCueGroupRenderer?.cues?.[0]?.transcriptCueRenderer;
    return sortTimedResults(
        list,
        mode,
        (entry) => Number(cueOf(entry)?.startOffsetMs) || 0,
        (entry) => cueOf(entry)?.cue?.simpleText
    );
}
