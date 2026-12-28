import { isSafeStorageSegment, STEAL_ASSETS_BUCKET } from "../uploads.ts";

export const WEBHOOK_SECRET_PLACEHOLDER = "whsec_your-webhook-signing-secret";
export const STORAGE_LIST_PAGE_SIZE = 100;
const REMOVE_BATCH_SIZE = 100;
const MAX_LIST_DEPTH = 5;

export function getClerkWebhookSigningSecret(): string | null {
  const secret = process.env.CLERK_WEBHOOK_SIGNING_SECRET?.trim();
  if (!secret || secret === WEBHOOK_SECRET_PLACEHOLDER) return null;
  return secret;
}

export type StorageEntry = {
  name: string;
  id?: string | null;
};

export type UserCleanupClient = {
  listAssetRows: (
    userId: string,
  ) => Promise<{ bucket: string; path: string }[]>;
  listStoragePrefix: (
    bucket: string,
    prefix: string,
    offset: number,
  ) => Promise<StorageEntry[]>;
  removeStorageObjects: (bucket: string, paths: string[]) => Promise<void>;
  deleteReferences: (userId: string) => Promise<void>;
  deleteCollections: (userId: string) => Promise<void>;
  deletePreferences: (userId: string) => Promise<void>;
};

async function collectPrefixObjects(
  client: UserCleanupClient,
  bucket: string,
  prefix: string,
  depth: number,
  out: Set<string>,
): Promise<void> {
  if (depth > MAX_LIST_DEPTH) {
    throw new Error("Storage listing depth exceeded during user cleanup");
  }
  let offset = 0;
  for (;;) {
    const entries = await client.listStoragePrefix(bucket, prefix, offset);
    if (entries.length === 0) break;
    for (const entry of entries) {
      if (!entry.name || entry.name === "." || entry.name === "..") continue;
      const fullPath = `${prefix}/${entry.name}`;
      if (entry.id === null || entry.id === undefined) {
        await collectPrefixObjects(client, bucket, fullPath, depth + 1, out);
      } else {
        out.add(fullPath);
      }
    }
    if (entries.length < STORAGE_LIST_PAGE_SIZE) break;
    offset += entries.length;
  }
}

function isOwnedStealAssetPath(userId: string, path: string): boolean {
  if (!path || path.startsWith("/")) return false;
  if (path.includes("\\") || path.includes("//")) return false;
  if (/(^|\/)\.\.?(\/|$)/.test(path)) return false;
  return path.startsWith(`${userId}/`);
}

export async function deleteClerkUserData(
  client: UserCleanupClient,
  userId: string,
): Promise<{ removedObjects: number }> {
  if (!isSafeStorageSegment(userId)) {
    throw new Error("Invalid Clerk user ID for cleanup");
  }

  const byBucket = new Map<string, Set<string>>();
  const addPath = (bucket: string, path: string) => {
    if (!bucket || !path) return;
    let set = byBucket.get(bucket);
    if (!set) {
      set = new Set<string>();
      byBucket.set(bucket, set);
    }
    set.add(path);
  };

  const assetRows = await client.listAssetRows(userId);
  for (const row of assetRows) {
    // Defense-in-depth under service-role: never delete outside steal-assets/<userId>/.
    if (
      row.bucket !== STEAL_ASSETS_BUCKET ||
      !isOwnedStealAssetPath(userId, row.path)
    ) {
      continue;
    }
    addPath(row.bucket, row.path);
  }

  const bucketObjects = new Set<string>();
  await collectPrefixObjects(
    client,
    STEAL_ASSETS_BUCKET,
    userId,
    0,
    bucketObjects,
  );
  for (const path of bucketObjects) {
    addPath(STEAL_ASSETS_BUCKET, path);
  }

  let removedObjects = 0;
  for (const [bucket, pathSet] of byBucket.entries()) {
    const paths = [...pathSet];
    for (let i = 0; i < paths.length; i += REMOVE_BATCH_SIZE) {
      const batch = paths.slice(i, i + REMOVE_BATCH_SIZE);
      await client.removeStorageObjects(bucket, batch);
      removedObjects += batch.length;
    }
  }

  // Delete references first so child rows cascade without redundant collection SET NULL writes.
  await client.deleteReferences(userId);
  await client.deleteCollections(userId);
  await client.deletePreferences(userId);

  return { removedObjects };
}
