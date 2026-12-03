// "Busy, try again later": the preview host answers 429 when a batch loads pages too fast
const RETRY_STATUS = new Set([429, 503]);
const MAX_RETRIES = 3;
const MAX_WAIT_MS = 30000;

// Retry-After in seconds when the server sends one, else 5 s, 10 s, 20 s. A little jitter
// keeps pages running side by side in a batch from all retrying at the same moment.
function retryDelay(response, attempt) {
  const after = Number(response.headers()['retry-after']);
  const base = Number.isFinite(after) && after > 0 ? after * 1000 : 5000 * 2 ** attempt;
  return Math.min(base, MAX_WAIT_MS) + Math.floor(Math.random() * 1000);
}

/**
 * page.goto that waits and reloads when the server answers 429 or 503, up to 3 times.
 * `onRetry()` runs before each reload, to clear whatever the busy answer left behind.
 * Returns the last response; its status is still 429/503 when every try was refused.
 */
export async function gotoWithRetry(page, url, { timeout, onRetry = () => {} } = {}) {
  let response = await page.goto(url, { waitUntil: 'load', timeout });
  let retries = 0;
  while (response && RETRY_STATUS.has(response.status()) && retries < MAX_RETRIES) {
    // eslint-disable-next-line no-await-in-loop
    await page.waitForTimeout(retryDelay(response, retries));
    retries += 1;
    onRetry();
    // eslint-disable-next-line no-await-in-loop
    response = await page.goto(url, { waitUntil: 'load', timeout });
  }
  return { response, retries };
}
