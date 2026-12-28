// The Clerk SDK tag, injected by server/package_site.py, is the only cloud backend; a checkout
// that has not been packaged stays local-only instead of reaching for a retired service.
const sapphireApi = document.querySelector('script[data-sapphire-api]');
const backend = sapphireApi ? createClerkBackend(sapphireApi.dataset.sapphireApi) : createUnavailableBackend();

function createUnavailableBackend() {
  const unavailable = async () => {
    throw Object.assign(new Error('Cloud sync needs the signed-in build of Sapphire.'), { code: 'unavailable' });
  };
  return {
    available: false,
    async init() {
      return false;
    },
    auth: {
      returning: false,
      hasSession: false,
      currentUser: unavailable,
      signIn: unavailable,
      signOut: unavailable,
      clearSignInReturn() {},
    },
    data: { get: unavailable, save: unavailable, remove: unavailable },
    profile: { get: unavailable, save: unavailable, pin: unavailable },
    invitations: { list: unavailable, send: unavailable, resolve: unavailable },
    study: { list: unavailable, change: unavailable },
    calendars: { list: unavailable, detail: unavailable, create: unavailable, change: unavailable },
    friends: {
      list: unavailable,
      request: unavailable,
      accept: unavailable,
      decline: unavailable,
      remove: unavailable,
      block: unavailable,
      unblock: unavailable,
    },
    leaderboard: {
      listAll: unavailable,
      get: unavailable,
      upsert: unavailable,
      update: unavailable,
      remove: unavailable,
      subscribe: () => null,
    },
    presence: { beat: unavailable, listAll: unavailable, subscribe: () => null },
    schedules: { list: unavailable },
  };
}
