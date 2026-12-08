// Registered only for sites the user granted. Asks the service worker to
// re-apply this site's saved rules to the new document. Runs no page logic.
chrome.runtime.sendMessage({ type: 'reshape:boot' }).catch(() => {});
