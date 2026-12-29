/** Called once before React, routing or session restoration. Never persist a bot credential. */
export function takeBotReturn(browser: Window) {
  const { hash, pathname, search } = browser.location;
  if (!hash.startsWith('#bot-return=')) return undefined;
  browser.history.replaceState(null, '', pathname + search);
  const match =
    /^#bot-return=([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\.([A-Za-z0-9_-]{43})$/.exec(hash);
  return match?.[1] && match[2] ? { attemptId: match[1], returnToken: match[2] } : null;
}
