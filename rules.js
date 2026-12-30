// Pure logic: platform limits and the exact request sent to the posting service. Kept apart so it can be tested.
export const PLATFORMS = [
  { id: 'tiktok', name: 'TikTok' },
  { id: 'instagram', name: 'Instagram' },
  { id: 'youtube', name: 'YouTube' },
  { id: 'facebook', name: 'Facebook' }
];
export const nameOf = (id) => (PLATFORMS.find((p) => p.id === id) || { name: id }).name;

export const CAPTION_MAX = 2200;
const MB = 1e6;
export const IG_DIRECT_MAX = 300 * MB;
export const IG_SOURCE_MAX = 1000 * MB;
export const FILE_MAX = 5000 * MB;

const TYPES = { mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/x-m4v', webm: 'video/webm' };
const OK_TYPES = new Set(Object.values(TYPES));

export function videoType(file) {
  if (OK_TYPES.has(file.type)) return file.type;
  return TYPES[(file.name.split('.').pop() || '').toLowerCase()] || null;
}

export function youtubeTitle(title, caption) {
  const clean = (s) => s.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
  const line = clean(title || '') || clean((caption || '').split('\n').find((l) => l.trim()) || '');
  return [...line].slice(0, 100).join('').trim();
}

/** Returns the first thing that would stop this post, in plain words, or ''. */
export function problem({ video, caption, ytTitle, targets }) {
  if (!video) return 'Pick a video first.';
  if (video.status === 'error') return 'The video did not upload. Tap Try again on it.';
  if (!targets.length) return 'Choose at least one place to post.';
  const has = (p) => targets.includes(p);
  const len = [...(caption || '')].length;
  if (len > CAPTION_MAX && (has('tiktok') || has('instagram'))) return `The caption is ${(len - CAPTION_MAX).toLocaleString('en-US')} characters too long.`;
  if (len > 5000) return 'The caption is too long.';
  if (has('youtube') && !youtubeTitle(ytTitle, caption)) return 'Write a caption. YouTube uses the first line as the title.';
  if ((caption.match(/#[\p{L}\p{N}_]+/gu) || []).length > 30 && has('instagram')) return 'Instagram allows 30 hashtags at most.';
  if (has('instagram') && video.size > IG_SOURCE_MAX) return 'This file is over 1 GB, too big for Instagram. Pick a smaller one or turn Instagram off.';
  const d = video.dur;
  if (d) {
    if (d < 3) return 'The video has to be at least 3 seconds long.';
    if (has('tiktok') && d > 600) return 'TikTok takes videos up to 10 minutes. Turn TikTok off or pick a shorter one.';
    if (has('instagram') && d > 900) return 'Instagram takes videos up to 15 minutes. Turn Instagram off or pick a shorter one.';
  }
  return '';
}

export const needsShrink = (video, targets) => targets.includes('instagram') && video.size > IG_DIRECT_MAX;

/** accounts: {platform: accountId}. when: Date or null for now. */
export function buildPost({ video, caption, ytTitle, ai, targets, accounts, when, igUrl }) {
  const media = (url) => [{ type: 'video', url }];
  const platforms = targets.map((p) => {
    const d = { platform: p, accountId: accounts[p] };
    if (p === 'tiktok') {
      d.platformOptions = { privacyLevel: 'PUBLIC_TO_EVERYONE', allowComment: true, allowDuet: true, allowStitch: true, contentPreviewConfirmed: true, expressConsentGiven: true };
      if (ai) d.platformOptions.videoMadeWithAi = true;
    }
    if (p === 'instagram') {
      d.platformOptions = { shareToFeed: true };
      if (ai) d.platformOptions.isAiGenerated = true;
      if (igUrl) d.customMedia = media(igUrl);
    }
    if (p === 'youtube') {
      d.platformOptions = { title: youtubeTitle(ytTitle, caption), visibility: 'public', madeForKids: false };
      if (ai) d.platformOptions.containsSyntheticMedia = true;
    }
    if (p === 'facebook') {
      const reel = video.w && video.h && video.h > video.w && video.dur >= 3 && video.dur <= 90;
      d.platformOptions = {};
      if (reel) d.platformOptions.contentType = 'reel';
      if (ai) d.platformOptions.isAiGenerated = true;
      if (!Object.keys(d.platformOptions).length) delete d.platformOptions;
    }
    return d;
  });
  const body = { content: caption, mediaItems: media(video.url), platforms };
  if (when) body.scheduledFor = when.toISOString();
  else body.publishNow = true;
  return body;
}

/** One line per destination for the Posts page. */
export function destState(post, d, now = Date.now()) {
  const future = new Date(post.scheduledFor).getTime() > now;
  if (d.status === 'published') {
    if (d.platform === 'youtube' && future) return { cls: 'wait', text: 'Uploaded, goes live on time' };
    return { cls: 'ok', text: 'Posted' };
  }
  if (d.status === 'failed') return { cls: 'bad', text: 'Did not post' };
  if (d.status === 'cancelled') return { cls: 'wait', text: 'Cancelled' };
  if (post.status === 'scheduled' && future) return { cls: 'wait', text: 'Waiting' };
  return { cls: 'wait', text: 'Posting…' };
}

export const isLive = (p, now = Date.now()) => p.status === 'publishing' || (p.status === 'scheduled' && new Date(p.scheduledFor).getTime() <= now + 60000);
