// X counts every link as 23 characters, and most emoji and CJK characters as 2.
// This is a close approximation of X's own counter, kept a little conservative.
export function tweetLength(text) {
  const noUrls = text.replace(/https?:\/\/\S+/g, '');
  const urls = (text.match(/https?:\/\/\S+/g) || []).length;
  let n = urls * 23;
  for (const ch of noUrls) n += ch.codePointAt(0) > 0x10ff ? 2 : 1;
  return n;
}
