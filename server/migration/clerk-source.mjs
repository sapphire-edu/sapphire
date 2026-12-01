// Used by `clerk migrate import --source`. external_id keeps existing Sapphire IDs intact.
import { readFileSync } from 'node:fs';

export default {
  key: 'sapphire',
  label: 'Sapphire (Appwrite)',
  transformer: { $id: 'userId', email: 'email', $createdAt: 'createdAt' },
  carries: {
    passwords: { level: 'no', note: 'Sapphire uses Google sign-in.' },
    mfa: { level: 'no', note: 'Accounts with MFA need individual migration.' },
    metadata: { level: 'partial', note: 'Copies the friends label to publicMetadata.friend.' },
  },
  preTransform(filePath) {
    const manifest = JSON.parse(readFileSync(filePath, 'utf8'));
    if (manifest.format !== 'sapphire-identities-v1' || !Array.isArray(manifest.users)) {
      throw new Error('Expected the users-only file from manage.py identities.');
    }
    // Generate access flags from the source booleans, never from a client-editable preference.
    const data = manifest.users.map((user) => {
      if (user.mfa !== false || typeof user.status !== 'boolean' ||
          typeof user.emailVerification !== 'boolean' || !Array.isArray(user.labels)) {
        throw new Error(`Review the source account and its authentication settings: ${user.$id}`);
      }
      const [firstName, ...lastName] = (user.name || '').trim().split(/\s+/);
      return {
        $id: user.$id, $createdAt: user.$createdAt,
        ...(user.emailVerification ? { email: user.email } : { unverifiedEmailAddresses: user.email }),
        ...(firstName ? { firstName } : {}),
        ...(lastName.length ? { lastName: lastName.join(' ') } : {}),
        banned: !user.status, publicMetadata: { friend: user.labels.includes('friends') },
      };
    });
    return { filePath, data };
  },
};
