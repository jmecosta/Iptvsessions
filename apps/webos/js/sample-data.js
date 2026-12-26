/* Kanalisto bundled demo catalogue: 32 invented example cards only.
   One unique demo image per card (js/demo-art.js scene), no repeats,
   no real channels/titles/logos/posters. Source names (YouTube,
   Twitch, Plex, Jellyfin, FAST, RSS, DLNA/NAS) label the kind of
   bring-your-own source the card illustrates; every title, group
   and example.com URL is fake and nothing here plays. Shared
   verbatim by webOS / Tizen / PWA. */
(function (global) {
  'use strict';
  var ROWS = [
    {"name": "Finland One", "group": "Your playlist · example", "kind": "live", "sourceType": "playlist", "scene": "lake", "tvgId": "finland-one.fake", "url": "https://example.com/live/{username}/{password}/finland-one.m3u8", "sample": true},
    {"name": "Sports One", "group": "Your playlist · example", "kind": "live", "sourceType": "playlist", "scene": "stadium", "tvgId": "sports-one.fake", "url": "https://example.com/live/{username}/{password}/sports-one.m3u8", "sample": true},
    {"name": "Cinema World", "group": "Your playlist · example", "kind": "live", "sourceType": "playlist", "scene": "cinema", "tvgId": "cinema-world.fake", "url": "https://example.com/live/{username}/{password}/cinema-world.m3u8", "sample": true},
    {"name": "World News", "group": "Your playlist · example", "kind": "live", "sourceType": "playlist", "scene": "city", "tvgId": "world-news.fake", "url": "https://example.com/live/{username}/{password}/world-news.m3u8", "sample": true},
    {"name": "Kids Channel", "group": "Your playlist · example", "kind": "live", "sourceType": "playlist", "scene": "balloons", "tvgId": "kids-channel.fake", "url": "https://example.com/live/{username}/{password}/kids-channel.m3u8", "sample": true},
    {"name": "Film Channel", "group": "Your playlist · example", "kind": "live", "sourceType": "playlist", "scene": "desert", "tvgId": "film-channel.fake", "url": "https://example.com/live/{username}/{password}/film-channel.m3u8", "sample": true},
    {"name": "Coast Life", "group": "Your playlist · example", "kind": "live", "sourceType": "playlist", "scene": "coast", "tvgId": "coast-life.fake", "url": "https://example.com/live/{username}/{password}/coast-life.m3u8", "sample": true},
    {"name": "Alpine Adventure", "group": "Your playlist · example", "kind": "live", "sourceType": "playlist", "scene": "alpine", "tvgId": "alpine-adventure.fake", "url": "https://example.com/live/{username}/{password}/alpine-adventure.m3u8", "sample": true},
    {"name": "Live Concert", "group": "Your playlist · example", "kind": "live", "sourceType": "playlist", "scene": "concert", "tvgId": "live-concert.fake", "url": "https://example.com/live/{username}/{password}/live-concert.m3u8", "sample": true},
    {"name": "Music Festival", "group": "Your playlist · example", "kind": "live", "sourceType": "playlist", "scene": "festival", "tvgId": "music-festival.fake", "url": "https://example.com/live/{username}/{password}/music-festival.m3u8", "sample": true},
    {"name": "Creator Studio", "group": "YouTube · example", "kind": "live", "sourceType": "youtube", "scene": "creator", "tvgId": "creator-studio.fake", "url": "https://example.com/live/{username}/{password}/creator-studio.m3u8", "sample": true},
    {"name": "Travel Vlogs", "group": "YouTube · example", "kind": "live", "sourceType": "youtube", "scene": "travelvlog", "tvgId": "travel-vlogs.fake", "url": "https://example.com/live/{username}/{password}/travel-vlogs.m3u8", "sample": true},
    {"name": "Cooking Lab", "group": "YouTube · example", "kind": "live", "sourceType": "youtube", "scene": "cooking", "tvgId": "cooking-lab.fake", "url": "https://example.com/live/{username}/{password}/cooking-lab.m3u8", "sample": true},
    {"name": "Tech Reviews", "group": "YouTube · example", "kind": "live", "sourceType": "youtube", "scene": "techreview", "tvgId": "tech-reviews.fake", "url": "https://example.com/live/{username}/{password}/tech-reviews.m3u8", "sample": true},
    {"name": "Live Game Room", "group": "Twitch · example", "kind": "live", "sourceType": "twitch", "scene": "gameroom", "tvgId": "live-game-room.fake", "url": "https://example.com/live/{username}/{password}/live-game-room.m3u8", "sample": true},
    {"name": "Speedrun Arena", "group": "Twitch · example", "kind": "live", "sourceType": "twitch", "scene": "esports", "tvgId": "speedrun-arena.fake", "url": "https://example.com/live/{username}/{password}/speedrun-arena.m3u8", "sample": true},
    {"name": "Music Stream", "group": "Twitch · example", "kind": "live", "sourceType": "twitch", "scene": "musicstream", "tvgId": "music-stream.fake", "url": "https://example.com/live/{username}/{password}/music-stream.m3u8", "sample": true},
    {"name": "Home Movies", "group": "Plex · example", "kind": "movie", "sourceType": "plex", "scene": "homecinema", "tvgId": "home-movies.fake", "url": "https://example.com/movie/{username}/{password}/home-movies.mp4", "sample": true},
    {"name": "Family Archive", "group": "Plex · example", "kind": "movie", "sourceType": "plex", "scene": "archive", "tvgId": "family-archive.fake", "url": "https://example.com/movie/{username}/{password}/family-archive.mp4", "sample": true},
    {"name": "Movie Night", "group": "Plex · example", "kind": "movie", "sourceType": "plex", "scene": "movienight", "tvgId": "movie-night.fake", "url": "https://example.com/movie/{username}/{password}/movie-night.mp4", "sample": true},
    {"name": "My Series", "group": "Jellyfin · example", "kind": "series", "sourceType": "jellyfin", "scene": "library", "tvgId": "my-series.fake", "url": "https://example.com/series/{username}/{password}/my-series.mp4", "sample": true},
    {"name": "Kids Library", "group": "Jellyfin · example", "kind": "series", "sourceType": "jellyfin", "scene": "kidsroom", "tvgId": "kids-library.fake", "url": "https://example.com/series/{username}/{password}/kids-library.mp4", "sample": true},
    {"name": "Nature Shelf", "group": "Jellyfin · example", "kind": "series", "sourceType": "jellyfin", "scene": "wildlife", "tvgId": "nature-shelf.fake", "url": "https://example.com/series/{username}/{password}/nature-shelf.mp4", "sample": true},
    {"name": "Retro Movies", "group": "FAST · example", "kind": "live", "sourceType": "fast", "scene": "retrofast", "tvgId": "retro-movies.fake", "url": "https://example.com/live/{username}/{password}/retro-movies.m3u8", "sample": true},
    {"name": "Nature Channel", "group": "FAST · example", "kind": "live", "sourceType": "fast", "scene": "rainforest", "tvgId": "nature-channel.fake", "url": "https://example.com/live/{username}/{password}/nature-channel.m3u8", "sample": true},
    {"name": "Comedy Club", "group": "FAST · example", "kind": "live", "sourceType": "fast", "scene": "comedy", "tvgId": "comedy-club.fake", "url": "https://example.com/live/{username}/{password}/comedy-club.m3u8", "sample": true},
    {"name": "Podcast Daily", "group": "RSS · example", "kind": "live", "sourceType": "rss", "scene": "podcast", "tvgId": "podcast-daily.fake", "url": "https://example.com/live/{username}/{password}/podcast-daily.m3u8", "sample": true},
    {"name": "Video Podcast", "group": "RSS · example", "kind": "live", "sourceType": "rss", "scene": "videopodcast", "tvgId": "video-podcast.fake", "url": "https://example.com/live/{username}/{password}/video-podcast.m3u8", "sample": true},
    {"name": "News Feed", "group": "RSS · example", "kind": "live", "sourceType": "rss", "scene": "newsroom", "tvgId": "news-feed.fake", "url": "https://example.com/live/{username}/{password}/news-feed.m3u8", "sample": true},
    {"name": "NAS Videos", "group": "DLNA / NAS · example", "kind": "movie", "sourceType": "dlna", "scene": "nas", "tvgId": "nas-videos.fake", "url": "https://example.com/movie/{username}/{password}/nas-videos.mp4", "sample": true},
    {"name": "Home Videos", "group": "DLNA / NAS · example", "kind": "movie", "sourceType": "dlna", "scene": "homevideo", "tvgId": "home-videos.fake", "url": "https://example.com/movie/{username}/{password}/home-videos.mp4", "sample": true},
    {"name": "Holiday Clips", "group": "DLNA / NAS · example", "kind": "movie", "sourceType": "dlna", "scene": "holiday", "tvgId": "holiday-clips.fake", "url": "https://example.com/movie/{username}/{password}/holiday-clips.mp4", "sample": true}
  ];
  global.KANALISTO_SAMPLE = ROWS;
  if (typeof module !== 'undefined' && module.exports) module.exports = ROWS;
})(typeof window !== 'undefined' ? window : globalThis);
