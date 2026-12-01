// The staging SDK tag opts into the Rust API. A failed Clerk login never falls back to Appwrite.
const sapphireApi = document.querySelector('script[data-sapphire-api]');
const backend = sapphireApi ? createClerkBackend(sapphireApi.dataset.sapphireApi) : createAppwriteBackend();

function createAppwriteBackend() {
  const DB = APPWRITE_DATABASE_ID;
  const COLLECTIONS = {
    data: APPWRITE_COLLECTION_ID,
    leaderboard: 'leaderboard',
    presence: 'presence',
    schedules: 'schedules',
  };
  const PAGE_SIZE = 100;

  let client = null;
  let account = null;
  let databases = null;

  function toUser(raw) {
    if (!raw) return null;
    return {
      id: raw.$id,
      name: raw.name || '',
      email: raw.email || '',
      avatarUrl: `${APPWRITE_ENDPOINT}/avatars/initials?name=${encodeURIComponent(raw.name || raw.email || 'User')}&project=${APPWRITE_PROJECT_ID}`,
      isFriend: Array.isArray(raw.labels) && raw.labels.includes('friends'),
    };
  }

  // Drops Appwrite's `$` metadata so callers only ever see `id` and their own fields.
  function toDoc(raw) {
    if (!raw || typeof raw !== 'object') return raw;
    const doc = { id: raw.$id };
    Object.keys(raw).forEach((key) => {
      if (!key.startsWith('$')) doc[key] = raw[key];
    });
    return doc;
  }

  function ownerPermissions(userId, { read = false } = {}) {
    const { Permission, Role } = Appwrite;
    const list = [Permission.update(Role.user(userId)), Permission.delete(Role.user(userId))];
    if (read) list.unshift(Permission.read(Role.user(userId)));
    return list;
  }

  async function listAll(collection) {
    const { Query } = Appwrite;
    const docs = [];
    let cursor = null;
    while (true) {
      const queries = [Query.limit(PAGE_SIZE)];
      if (cursor) queries.push(Query.cursorAfter(cursor));
      const res = await databases.listDocuments(DB, collection, queries);
      const page = res.documents || [];
      docs.push(...page.map(toDoc));
      if (page.length < PAGE_SIZE) break;
      cursor = page[page.length - 1].$id;
    }
    return docs;
  }

  // Returns an unsubscribe function, or null when live updates aren't available.
  function subscribe(collection, onEvent) {
    if (typeof client?.subscribe !== 'function') return null;
    return client.subscribe(`databases.${DB}.collections.${collection}.documents`, (event) => {
      onEvent({
        deleted: Boolean(event?.events?.some((name) => name.endsWith('.delete'))),
        doc: toDoc(event?.payload),
      });
    });
  }

  return {
    // True once the SDK loaded and the client is set up.
    get available() {
      return Boolean(databases);
    },

    init() {
      if (!window.Appwrite) return false;
      const { Client, Account, Databases } = Appwrite;
      client = new Client().setEndpoint(APPWRITE_ENDPOINT).setProject(APPWRITE_PROJECT_ID);
      account = new Account(client);
      databases = new Databases(client);
      return true;
    },

    auth: {
      // Throws when nobody is signed in.
      async currentUser() {
        return toUser(await account.get());
      },
      async signIn(redirect) {
        return account.createOAuth2Session('google', redirect, redirect);
      },
      async signOut() {
        await account.deleteSession('current');
      },
    },

    // One document per user holding their whole synced dataset.
    data: {
      async get(userId) {
        return toDoc(await databases.getDocument(DB, COLLECTIONS.data, userId));
      },
      async save(userId, fields) {
        try {
          await databases.updateDocument(DB, COLLECTIONS.data, userId, fields);
        } catch (error) {
          if (error?.code !== 404) throw error;
          await databases.createDocument(DB, COLLECTIONS.data, userId, fields, ownerPermissions(userId, { read: true }));
        }
      },
      async remove(userId) {
        await databases.deleteDocument(DB, COLLECTIONS.data, userId);
      },
    },

    leaderboard: {
      listAll() {
        return listAll(COLLECTIONS.leaderboard);
      },
      async get(id) {
        return toDoc(await databases.getDocument(DB, COLLECTIONS.leaderboard, id));
      },
      // Creates the entry, or overwrites it when it already exists (shared from another device).
      async upsert(id, fields) {
        try {
          await databases.createDocument(DB, COLLECTIONS.leaderboard, id, fields);
        } catch (error) {
          if (error?.code !== 409) throw error;
          await databases.updateDocument(DB, COLLECTIONS.leaderboard, id, fields);
        }
      },
      async update(id, fields) {
        await databases.updateDocument(DB, COLLECTIONS.leaderboard, id, fields);
      },
      async remove(id) {
        await databases.deleteDocument(DB, COLLECTIONS.leaderboard, id);
      },
      subscribe(onEvent) {
        return subscribe(COLLECTIONS.leaderboard, onEvent);
      },
    },

    presence: {
      // Friends can read every presence doc, but only the owner can change theirs.
      async beat(userId, fields) {
        try {
          await databases.updateDocument(DB, COLLECTIONS.presence, userId, fields);
        } catch (error) {
          if (error?.code !== 404) throw error;
          await databases.createDocument(DB, COLLECTIONS.presence, userId, { userId, ...fields }, ownerPermissions(userId));
        }
      },
      listAll() {
        return listAll(COLLECTIONS.presence);
      },
      subscribe(onEvent) {
        return subscribe(COLLECTIONS.presence, onEvent);
      },
    },

    // Read-only, newest first. Only readable by friends (enforced server-side).
    schedules: {
      async list(limit = 50) {
        const { Query } = Appwrite;
        const res = await databases.listDocuments(DB, COLLECTIONS.schedules, [
          Query.orderDesc('$createdAt'),
          Query.limit(limit),
        ]);
        return (res.documents || []).map(toDoc);
      },
    },
  };
}
