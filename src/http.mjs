// One HTTP helper for every outside call. Retries what is temporary
// (network errors, 429, 5xx) and fails at once on everything else.
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function request(fetchFn, url, init = {}, { label = 'request', retries = 3, sleep = wait } = {}) {
  let lastError;
  for (let attempt = 0; ; attempt++) {
    let res = null;
    try {
      res = await fetchFn(url, init);
    } catch (e) {
      lastError = new Error(`${label}: network error: ${e.message}`);
    }
    if (res && res.ok) return res;
    if (res) {
      const body = (await res.text().catch(() => '')).slice(0, 300);
      lastError = new Error(`${label} failed (${res.status}): ${body}`);
      if (res.status !== 429 && res.status < 500) throw lastError;
    }
    if (attempt >= retries) throw lastError;
    await sleep(1000 * 2 ** attempt);
  }
}
