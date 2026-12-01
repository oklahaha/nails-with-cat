const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/**
 * 22 letters and digits, the shape of AppSheet's keys (預約ID, photo file
 * names): the time in base 62, then 15 random ones. Two ids clash only if made
 * in the same millisecond with the same draws, however weak Math.random is.
 */
export function randomId(random: () => number = Math.random, now = Date.now()): string {
  let id = '';
  // 7 characters hold the milliseconds until 2081
  for (let i = 0, t = now; i < 7; i++, t = Math.floor(t / 62)) id = ID_CHARS[t % 62] + id;
  for (let i = 0; i < 15; i++) id += ID_CHARS[Math.floor(random() * ID_CHARS.length)];
  return id;
}
