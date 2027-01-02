import { strict as assert } from 'node:assert';
import test from 'node:test';

import { GlobalStore } from '../src/source/utils/common';
import { transformThreadToCommentItems } from '../src/source/utils/youtubeDataApi/transform';
import { runSearchOnComments } from '../src/source/web-resources/search/commentsSearch';
import { buildInstantSearchResult } from '../src/source/web-resources/search/instantCommentsSearch';
import {
    isSortSupported,
    resolveSort,
    sortChatResults,
    sortComments,
    sortTranscriptResults
} from '../src/source/web-resources/search/resultSort';
import type { ChatItem, CommentItem, ICommentsFuseResult } from '../src/source/utils/interfaces/i_types';
import type { ResultSort, SortMode } from '../src/source/web-resources/search/resultSort';
import type { SearchContext, SortOrder } from '../src/source/web-resources/search/types';

interface CommentOverrides {
    likeCount?: number | string;
    voteCount?: { simpleText: string };
    likesForSort?: number;
    replyCount?: number;
    publishedAtMs?: number;
    content?: string;
    image?: boolean;
    member?: boolean;
}

function makeComment(id: string, index: number, overrides: CommentOverrides = {}): CommentItem {
    const { content = 'hello', image, member, ...renderer } = overrides;
    return {
        typeComment: 'C',
        _index: index,
        commentRenderer: {
            commentId: id,
            authorText: { simpleText: 'user' },
            contentText: {
                fullText: content,
                runs: [
                    { text: content },
                    ...(image ? [{ attachment: { image: { url: 'https://example.com/a.webp', isImage: true } } }] : [])
                ]
            },
            ...(member ? { sponsorCommentBadge: { sponsorCommentBadgeRenderer: { tooltip: 'Member' } } } : {}),
            ...renderer
        }
    } as CommentItem;
}

function makeContext(sort?: SortName, buttonOrders: Partial<Record<string, SortOrder>> = {}): SearchContext {
    return {
        sort: sort && by(sort),
        extendedSearch: { enabled: false, title: false, main: false },
        sortOrders: { comments: buttonOrders, chat: {}, transcript: {} }
    };
}

/** 'likes' is the sort in its own direction, '-likes' the reversed one. */
type SortName = SortMode | `-${SortMode}`;

function by(name: SortName): ResultSort {
    return { mode: name.replace('-', '') as SortMode, reversed: name.startsWith('-') };
}

function toEntries(items: CommentItem[]): ICommentsFuseResult[] {
    return items.map((item) => ({ item, refIndex: item._index ?? 0 }));
}

function ids(results: ICommentsFuseResult[]): string[] {
    return results.map((entry) => (entry.item as CommentItem).commentRenderer.commentId);
}

test('sortComments: orders by each criterion and breaks ties newest first', () => {
    const entries = toEntries([
        makeComment('old', 3, { likeCount: 5, replyCount: 2, content: 'aaaa' }),
        makeComment('new', 0, { likeCount: 5, content: 'aa' }),
        makeComment('mid', 1, { likeCount: 9, replyCount: 2, content: 'aaaa' }),
        makeComment('none', 2, { content: '👍👍👍' })
    ]);

    assert.deepEqual(ids(sortComments(entries, by('date'))), ['new', 'mid', 'none', 'old']);
    assert.deepEqual(ids(sortComments(entries, by('-date'))), ['old', 'none', 'mid', 'new']);
    assert.deepEqual(ids(sortComments(entries, by('likes'))), ['mid', 'new', 'old', 'none']);
    assert.deepEqual(ids(sortComments(entries, by('replies'))), ['mid', 'old', 'new', 'none']);
    assert.deepEqual(ids(sortComments(entries, by('length'))), ['mid', 'old', 'none', 'new']);
});

/** A comment whose text mentions these video times, in order (as both loaders store them). */
function makeTimedComment(
    id: string,
    index: number,
    times: Array<number | string>,
    publishedAtMs?: number
): CommentItem {
    const item = makeComment(id, index, { publishedAtMs });
    item.commentRenderer.isTimeLine = 'timeline';
    item.commentRenderer.contentText = {
        fullText: id,
        runs: [
            // Channel and plain links are stored with -1 or without a time.
            { text: '@user', navigationEndpoint: { watchEndpoint: { startTimeSeconds: -1 } } },
            { text: 'link', navigationEndpoint: {} },
            ...times.map((time) => ({
                text: Number(time) === 0 ? '0:00' : String(time),
                navigationEndpoint: { watchEndpoint: { startTimeSeconds: time as number } }
            }))
        ]
    };
    return item;
}

test('sortComments: video time uses the first time in the text, 0:00 counts, ties go newest first', () => {
    const entries = toEntries([
        makeTimedComment('none', 0, []),
        makeTimedComment('9s', 1, [9, 1]),
        makeTimedComment('10s-old', 5, [10]),
        makeTimedComment('10s-new', 2, ['10']),
        makeTimedComment('0s', 4, [0, 500])
    ]);

    assert.deepEqual(ids(sortComments(entries, by('videoTime'))), ['0s', '9s', '10s-new', '10s-old', 'none']);
});

test('sortComments: a link to the video without a time is not a video time', () => {
    const withLink = (id: string, index: number, url: string, times: number[] = []): CommentItem => {
        const item = makeTimedComment(id, index, times);
        item.commentRenderer.contentText?.runs?.unshift({
            text: url,
            navigationEndpoint: { watchEndpoint: { startTimeSeconds: 0 } }
        });
        return item;
    };
    const entries = toEntries([
        withLink('link', 0, 'https://youtu.be/video123456?si=abc'),
        withLink('link+20s', 1, 'https://youtu.be/video123456', [20]),
        makeTimedComment('10s', 2, [10]),
        withLink('t=0', 3, 'https://youtu.be/video123456?t=0'),
        withLink('unreadable', 4, 'https://youtu.be/video123456?t=0abc')
    ]);

    assert.deepEqual(ids(sortComments(entries, by('videoTime'))), ['t=0', '10s', 'link+20s', 'link', 'unreadable']);
});

test('runSearchOnComments: Video time wins over the sortTimestamp option, which still drives Default', () => {
    const items = [
        makeTimedComment('late', 0, [90]),
        makeTimedComment('early', 1, [5]),
        makeTimedComment('mid', 2, [30])
    ];
    const order = (sort: SortName, button: SortOrder, query = ''): string[] =>
        ids(
            runSearchOnComments(query, { timestamp: true }, items, makeContext(sort, { ycs_btn_timestamps: button }))
                .results
        );

    try {
        for (const option of [false, true]) {
            GlobalStore.sortTimestamp = option;
            assert.deepEqual(order('videoTime', 'oldest'), ['early', 'mid', 'late']);
            assert.deepEqual(order('videoTime', 'newest', 'late'), ['late']);
            assert.deepEqual(order('default', 'newest'), option ? ['early', 'mid', 'late'] : ['late', 'early', 'mid']);
            assert.deepEqual(order('default', 'oldest'), option ? ['late', 'mid', 'early'] : ['mid', 'early', 'late']);
        }
    } finally {
        delete GlobalStore.sortTimestamp;
    }
});

test('sortComments: video time reads comments loaded through the YouTube Data API', () => {
    const fromApi = (id: string, index: number, textDisplay: string): CommentItem => {
        const snippet = {
            textDisplay,
            authorDisplayName: 'user',
            authorProfileImageUrl: '',
            authorChannelUrl: '',
            likeCount: 0,
            publishedAt: '2026-01-01T00:00:00Z'
        };
        const thread = { id, snippet: { topLevelComment: { id, snippet }, totalReplyCount: 0 } };
        const [item] = transformThreadToCommentItems(thread as any, 'video123456');
        return { ...item, _index: index };
    };
    const items = [
        fromApi('late', 0, 'see <a href="https://www.youtube.com/watch?v=video123456&amp;t=83">1:23</a>'),
        fromApi('start', 1, 'from 0:00 on'),
        fromApi('mid', 2, 'at 0:42'),
        fromApi('none', 3, 'no time'),
        // How the API really returns 0:00: a link without a time.
        fromApi(
            'zero-chapter',
            5,
            '<a href="https://www.youtube.com/watch?v=video123456">0:00</a> intro, <a href="https://www.youtube.com/watch?v=video123456&amp;t=20">0:20</a>'
        ),
        fromApi(
            'zero-link',
            4,
            '<a href="https://www.youtube.com/watch?v=video123456&amp;t=0">https://www.youtube.com/watch?v=video123456&amp;t=0</a>'
        )
    ];

    const result = runSearchOnComments('', { timestamp: true }, items, makeContext('videoTime'), {
        preferPublishedAtOrder: true
    });
    assert.deepEqual(ids(result.results), ['start', 'zero-chapter', 'zero-link', 'mid', 'late']);
});

test('resolveSort: Video time applies to the Time stamps filter only and is newest first elsewhere', () => {
    for (const picked of [by('videoTime'), by('-videoTime')]) {
        assert.deepEqual(resolveSort(picked, { timestamp: true }), picked);
        assert.deepEqual(resolveSort(picked, { images: true }), by('date'));
        assert.deepEqual(resolveSort(picked), by('date'));
    }
    assert.deepEqual(resolveSort(by('-likes'), { images: true }), by('-likes'));
});

test('sortComments: reversed orders keep ties newest first and a missing like count at 0', () => {
    const entries = toEntries([
        makeComment('old', 3, { likeCount: 5, replyCount: 2, content: 'aaaa' }),
        makeComment('new', 0, { likeCount: 5, content: 'aa' }),
        makeComment('mid', 1, { likeCount: '1.2K', replyCount: 2, content: 'aaaa' }),
        makeComment('none', 2, { content: 'aaa' })
    ]);

    assert.deepEqual(ids(sortComments(entries, by('-date'))), ['old', 'none', 'mid', 'new']);
    assert.deepEqual(ids(sortComments(entries, by('-likes'))), ['none', 'new', 'old', 'mid']);
    assert.deepEqual(ids(sortComments(entries, by('-replies'))), ['new', 'none', 'mid', 'old']);
    assert.deepEqual(ids(sortComments(entries, by('-length'))), ['new', 'none', 'mid', 'old']);
});

test('sortComments: reversed video time still puts comments without a time last', () => {
    const entries = toEntries([
        makeTimedComment('none', 0, []),
        makeTimedComment('0s', 4, [0]),
        makeTimedComment('10s-old', 5, [10]),
        makeTimedComment('10s-new', 2, [10]),
        makeTimedComment('9s', 1, [9])
    ]);
    assert.deepEqual(ids(sortComments(entries, by('-videoTime'))), ['10s-new', '10s-old', '9s', '0s', 'none']);
});

test('runSearchOnComments: Replied keeps only comments with replies and takes the picked sort', () => {
    const items = [
        makeComment('no-replies', 0, { likeCount: 99 }),
        makeComment('few', 1, { likeCount: 7, replyCount: 1 }),
        makeComment('many', 2, { likeCount: 3, replyCount: 8 })
    ];
    const order = (sort: SortName): string[] =>
        ids(runSearchOnComments('', { replied: true }, items, makeContext(sort)).results);

    assert.deepEqual(order('default'), ['many', 'few']);
    assert.deepEqual(order('likes'), ['few', 'many']);
    assert.deepEqual(order('-likes'), ['many', 'few']);
    assert.deepEqual(order('date'), ['few', 'many']);
});

test('sortComments: does not reorder the input list', () => {
    const entries = toEntries([makeComment('a', 1, { likeCount: 1 }), makeComment('b', 0, { likeCount: 2 })]);
    sortComments(entries, by('likes'));
    assert.deepEqual(ids(entries), ['a', 'b']);
});

test('sortComments: abbreviated like counts compare by value; a missing count goes last', () => {
    const entries = toEntries([
        makeComment('none', 0),
        makeComment('999', 1, { likeCount: 999 }),
        makeComment('1.2K', 2, { likeCount: '1.2K' }),
        makeComment('1.2M', 3, { voteCount: { simpleText: '1.2M' } }),
        makeComment('12K', 4, { likeCount: '12K' }),
        // A zero stored by an older version must not hide the real count.
        makeComment('2K', 5, { likeCount: '2K', likesForSort: 0 })
    ]);

    assert.deepEqual(ids(sortComments(entries, by('likes'))), ['1.2M', '12K', '2K', '1.2K', '999', 'none']);
});

test('runSearchOnComments: the Likes button also ranks abbreviated counts by value', () => {
    const items = [makeComment('999', 0, { likeCount: 999 }), makeComment('1.2K', 1, { likeCount: '1.2K' })];
    assert.deepEqual(ids(runSearchOnComments('', { likes: true }, items, makeContext()).results), ['1.2K', '999']);
});

test('runSearchOnComments: a picked sort orders a filter and leaves its button state alone', () => {
    const items = [
        makeComment('plain', 0, { likeCount: 100 }),
        makeComment('low', 1, { likeCount: 1, image: true, member: true }),
        makeComment('high', 2, { likeCount: 50, image: true, member: true })
    ];

    for (const filter of [{ images: true }, { members: true }]) {
        const result = runSearchOnComments('', { ...filter, sortOrder: 'oldest' }, items, makeContext('likes'));
        assert.deepEqual(ids(result.results), ['high', 'low']);
        assert.deepEqual(result.buttonStates, {});
    }
});

test('runSearchOnComments: Default follows the button direction', () => {
    const items = [makeComment('new', 0, { image: true }), makeComment('old', 1, { image: true, likeCount: 9 })];
    const result = runSearchOnComments(
        '',
        { images: true },
        items,
        makeContext('default', { ycs_btn_images: 'oldest' })
    );

    assert.deepEqual(ids(result.results), ['old', 'new']);
    assert.deepEqual(result.buttonStates.ycs_btn_images, {
        order: 'oldest',
        title: 'Shows images in comments (Oldest)',
        label: undefined
    });
});

test('runSearchOnComments: text search follows a picked sort and returns to relevance on Default', () => {
    const items = [
        makeComment('weak', 0, { content: 'a long sentence that mentions a cat near its end', likeCount: 9 }),
        makeComment('exact', 1, { content: 'cat', likeCount: 1 }),
        makeComment('miss', 2, { content: 'dog', likeCount: 99 })
    ];

    assert.deepEqual(ids(runSearchOnComments('cat', undefined, items, makeContext('likes')).results), [
        'weak',
        'exact'
    ]);
    assert.deepEqual(ids(runSearchOnComments('cat', undefined, items, makeContext('default')).results), [
        'exact',
        'weak'
    ]);
});

test('buildInstantSearchResult: keeps API relevance on Default, sorts loaded matches otherwise', () => {
    const items = [
        makeComment('a', 0, { likeCount: 1, publishedAtMs: 100 }),
        makeComment('b', 1, { likeCount: 3, publishedAtMs: 300 }),
        makeComment('c', 2, { likeCount: 3, publishedAtMs: 400 })
    ];

    assert.deepEqual(ids(buildInstantSearchResult('q', items).results), ['a', 'b', 'c']);
    assert.deepEqual(ids(buildInstantSearchResult('q', items, by('date')).results), ['c', 'b', 'a']);
    assert.deepEqual(ids(buildInstantSearchResult('q', items, by('likes')).results), ['c', 'b', 'a']);
    assert.deepEqual(ids(buildInstantSearchResult('q', items, by('-date')).results), ['a', 'b', 'c']);
    assert.deepEqual(ids(buildInstantSearchResult('q', items, by('-likes')).results), ['a', 'c', 'b']);
});

test('isSortSupported: only comments have like and reply counts', () => {
    for (const source of ['chat', 'transcript'] as const) {
        assert.equal(isSortSupported(source, 'likes'), false);
        assert.equal(isSortSupported(source, 'replies'), false);
        assert.equal(isSortSupported(source, 'videoTime'), false);
        assert.equal(isSortSupported(source, 'length'), true);
    }
    assert.equal(isSortSupported('comments', 'likes'), true);
});

test('sortChatResults: newest is the latest message, unsupported sorts stay in time order', () => {
    const entries = [
        ['2000', 'hello there'],
        ['3000', 'yo'],
        ['1000', 'hi']
    ].map(([timestampUsec, fullText], refIndex) => ({
        refIndex,
        item: {
            replayChatItemAction: {
                actions: [
                    {
                        addChatItemAction: {
                            item: { liveChatTextMessageRenderer: { timestampUsec, message: { fullText } } }
                        }
                    }
                ]
            }
        } as unknown as ChatItem
    }));
    const order = (sort: SortName): number[] => sortChatResults(entries, by(sort)).map((entry) => entry.refIndex);

    assert.deepEqual(order('date'), [1, 0, 2]);
    assert.deepEqual(order('-date'), [2, 0, 1]);
    assert.deepEqual(order('length'), [0, 1, 2]);
    assert.deepEqual(order('likes'), order('-date'));
    assert.deepEqual(order('-length'), [1, 2, 0]);
    assert.deepEqual(order('-likes'), order('-date'), 'time order has no reversed form');
    assert.deepEqual(order('replies'), order('-date'));
    assert.deepEqual(order('videoTime'), order('-date'));
});

test('sortTranscriptResults: sorts by cue time or length, unsupported sorts stay in time order', () => {
    const entries = [
        ['9000', 'a much longer line'],
        ['10000', 'end'],
        ['0', 'intro']
    ].map(([startOffsetMs, simpleText], refIndex) => ({
        refIndex,
        item: {
            transcriptCueGroupRenderer: {
                cues: [{ transcriptCueRenderer: { startOffsetMs, cue: { simpleText } } }]
            }
        } as any
    }));
    const order = (sort: SortName): number[] => sortTranscriptResults(entries, by(sort)).map((entry) => entry.refIndex);

    assert.deepEqual(order('date'), [1, 0, 2]);
    assert.deepEqual(order('length'), [0, 2, 1]);
    assert.deepEqual(order('-length'), [1, 2, 0]);
    assert.deepEqual(order('likes'), [2, 0, 1]);
    assert.deepEqual(order('-likes'), [2, 0, 1]);
    assert.deepEqual(order('videoTime'), [2, 0, 1]);
});
