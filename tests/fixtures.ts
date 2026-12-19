/** Hand-made responses shaped like the real sites' JSON (trimmed to the fields mods use). */

export function redditListing(page: number, perPage = 3, pages = 3) {
  const children = Array.from({ length: perPage }, (_, i) => {
    const n = page * perPage + i;
    return {
      kind: 't3',
      data: {
        name: `t3_${n}`,
        subreddit: ['programming', 'AskReddit', 'rust'][n % 3],
        title: `Post ${n}`,
        created_utc: 1_735_000_000 + n * 86_400 * 10,
        score: n * 10,
        permalink: `/r/x/comments/${n}`,
      },
    };
  });
  return { kind: 'Listing', data: { after: page < pages - 1 ? `t3_${page * perPage + perPage - 1}` : null, children } };
}

const user = (screen: string, name: string, legacyOnly = false) => ({
  result: legacyOnly
    ? { __typename: 'User', legacy: { screen_name: screen, name } }
    : { __typename: 'User', core: { screen_name: screen, name }, legacy: {} },
});

const tweetEntry = (id: string, author: string, extra: Record<string, unknown> = {}) => ({
  entryId: `tweet-${id}`,
  sortIndex: id,
  content: {
    entryType: 'TimelineTimelineItem',
    __typename: 'TimelineTimelineItem',
    itemContent: {
      itemType: 'TimelineTweet',
      __typename: 'TimelineTweet',
      tweet_results: {
        result: {
          __typename: 'Tweet',
          rest_id: id,
          core: { user_results: user(author, author.toUpperCase()) },
          legacy: { created_at: 'Wed Oct 10 20:19:24 +0000 2025', favorite_count: 3, full_text: 'hello' },
          // a quoted tweet must NOT be counted as its own item
          quoted_status_result: {
            result: { __typename: 'Tweet', rest_id: `q${id}`, core: { user_results: user('quoted', 'Q') } },
          },
        },
      },
      ...extra,
    },
  },
});

export const xLikesResponse = {
  data: {
    user: {
      result: {
        __typename: 'User',
        timeline: {
          timeline: {
            instructions: [
              { type: 'TimelineClearCache' },
              {
                type: 'TimelineAddEntries',
                entries: [
                  tweetEntry('1', 'alice'),
                  tweetEntry('2', 'alice'),
                  {
                    entryId: 'tweet-3',
                    content: {
                      entryType: 'TimelineTimelineItem',
                      itemContent: {
                        itemType: 'TimelineTweet',
                        tweet_results: {
                          result: {
                            __typename: 'TweetWithVisibilityResults',
                            tweet: {
                              rest_id: '3',
                              core: { user_results: user('bob', 'Bob', true) },
                              legacy: { created_at: 'Mon Sep 01 10:00:00 +0000 2025' },
                            },
                          },
                        },
                      },
                    },
                  },
                  { entryId: 'cursor-bottom-1', content: { entryType: 'TimelineTimelineCursor', value: 'NEXT', cursorType: 'Bottom' } },
                ],
              },
            ],
          },
        },
      },
    },
  },
};

export const xHomeResponse = {
  data: {
    home: {
      home_timeline_urt: {
        instructions: [
          {
            type: 'TimelineAddEntries',
            entries: [
              tweetEntry('10', 'carol'),
              tweetEntry('11', 'brand', { promotedMetadata: { advertiser_results: {} } }),
              {
                entryId: 'home-conversation-1',
                content: {
                  entryType: 'TimelineTimelineModule',
                  items: [
                    { entryId: 'c-12', item: tweetEntry('12', 'carol').content },
                    { entryId: 'c-13', item: tweetEntry('13', 'dave').content },
                  ],
                },
              },
              { entryId: 'who-to-follow', content: { entryType: 'TimelineTimelineModule', items: [{ item: { itemContent: { itemType: 'TimelineUser' } } }] } },
            ],
          },
        ],
      },
    },
  },
};
