import {
  AUTOMATIC_PICTURE_DOMAINS,
  isPreviewImageBucket,
  r2ObjectId,
  routeR2ObjectId,
} from '@bifrost/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import type { R2MetadataUpdate, StorageListParams } from '@/lib/api-client';
import { api } from '@/lib/api-client';
import { PREVIEW_SOURCE_DETAILS_TIMEOUT_MS, requestDeadline } from '@/lib/preview-image';
import { retryReads } from '@/lib/query-retry';
import type { RouteWithDomain } from '@/lib/schemas';
import { storageListsAreStale } from '@/lib/storage-write-outcome';
import { routeKeys, usePendingRouteView } from './use-routes';

// =============================================================================
// Query Keys
// =============================================================================

export const storageKeys = {
  all: ['storage'] as const,
  buckets: ['storage', 'buckets'] as const,
  list: (bucket: string, params?: StorageListParams) => ['storage', bucket, params ?? {}] as const,
  meta: (bucket: string, key: string) => ['storage', bucket, 'meta', key] as const,
};

// =============================================================================
// Queries
// =============================================================================

export function useStorageBuckets() {
  return useQuery({
    queryKey: storageKeys.buckets,
    queryFn: () => api.storage.listBuckets(),
  });
}

/**
 * One page of a bucket's folder. While another page or folder loads, the
 * previous rows stay, but only rows of the SAME bucket (v1.51.7): the page
 * acts on the bucket it shows, so a row kept from another one would have its
 * key deleted, renamed or replaced in the wrong bucket.
 */
export function useStorageObjects(bucket: string, params?: StorageListParams) {
  return useQuery({
    queryKey: storageKeys.list(bucket, params),
    queryFn: () => api.storage.listObjects(bucket, params),
    placeholderData: (previous, query) => (query?.queryKey[1] === bucket ? previous : undefined),
    enabled: !!bucket,
  });
}

/**
 * Read options a caller may narrow (v1.48.0): a read whose miss is expected,
 * such as the route form's stored-type read, turns off retries and the
 * refetch on window focus. Unset fields keep the client defaults.
 */
export interface ObjectMetaReadOptions {
  retry?: boolean;
  refetchOnWindowFocus?: boolean;
}

/**
 * A file's details within the image maker's own details deadline (v1.51.2,
 * `PREVIEW_SOURCE_DETAILS_TIMEOUT_MS`): the route form holds the maker until
 * this read answers, so one that never settles must end too. Past it the
 * request is aborted and the read fails with the fixed `sourceTimedOut` text,
 * also when the request ignores its signal. `signal` (the query's) cancels it
 * early. A read that failed keeps its own error: the live card tells a 404
 * from any other failure.
 */
async function readObjectMeta(bucket: string, key: string, signal: AbortSignal) {
  const deadline = requestDeadline(signal, PREVIEW_SOURCE_DETAILS_TIMEOUT_MS);
  try {
    return await Promise.race([
      api.storage.getObjectMeta(bucket, key, deadline.signal),
      deadline.expired,
    ]);
  } finally {
    deadline.clear();
  }
}

export function useObjectMeta(bucket: string, key: string, options: ObjectMetaReadOptions = {}) {
  return useQuery({
    queryKey: storageKeys.meta(bucket, key),
    queryFn: ({ signal }) => readObjectMeta(bucket, key, signal),
    enabled: !!bucket && !!key,
    ...options,
  });
}

/**
 * Whether the automatic cache purges can work. Under a key of its own, so that a storage
 * write does not ask Cloudflare again. An answer is kept for five minutes; a request that
 * failed is sent again when the page is next opened. An older Worker, and one that does
 * not answer, says nothing: only a certain refusal warns.
 */
export function usePurgeCheck() {
  return useQuery({
    queryKey: ['purge-check'],
    queryFn: () => api.storage.purgeCheck(),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
}

/**
 * The pictures that could not be removed. Not asked for while no domain shows pictures.
 * Under the storage key, so deleting one asks again; and every minute, because a removal
 * is tried for some time after the write that began it.
 */
export function usePicturesLeft() {
  return useQuery({
    queryKey: [...storageKeys.all, 'pictures-left'],
    queryFn: () => api.storage.picturesLeft(),
    staleTime: 30_000,
    refetchInterval: 60_000,
    enabled: AUTOMATIC_PICTURE_DOMAINS.length > 0,
    retry: retryReads(1),
  });
}

// =============================================================================
// Mutations
// =============================================================================

/**
 * What every storage write does with the cached lists: they are read
 * again after a success, and after a failure that leaves them showing something
 * else than what is stored (`storageListsAreStale`). A refusal changed nothing
 * and reads nothing.
 */
function useStorageRefresh() {
  const queryClient = useQueryClient();
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: storageKeys.all });
  };
  return {
    onSuccess: refresh,
    onError: (error: unknown) => {
      if (storageListsAreStale(error)) refresh();
    },
  };
}

export function useUploadObject() {
  return useMutation({
    ...useStorageRefresh(),
    mutationFn: ({
      bucket,
      file,
      key,
      options,
    }: {
      bucket: string;
      file: File;
      key: string;
      options?: { overwrite?: boolean; expectedVersion?: string | undefined };
    }) => api.storage.uploadObject(bucket, file, key, options),
  });
}

/**
 * The Storage page's text for an upload or Replace whose 2xx answer could not
 * be read (v1.49.0): the file may have been stored, so the operator checks
 * the list before uploading again.
 */
export const UPLOAD_ANSWER_UNREADABLE =
  "The upload's answer could not be read; check the list before uploading again.";

export function useDeleteObject() {
  return useMutation({
    ...useStorageRefresh(),
    mutationFn: ({
      bucket,
      key,
      expectedVersion,
    }: {
      bucket: string;
      key: string;
      expectedVersion?: string | undefined;
    }) => api.storage.deleteObject(bucket, key, expectedVersion),
  });
}

export function useRenameObject() {
  return useMutation({
    ...useStorageRefresh(),
    mutationFn: ({ bucket, oldKey, newKey }: { bucket: string; oldKey: string; newKey: string }) =>
      api.storage.renameObject(bucket, oldKey, newKey),
  });
}

export function useMoveObject() {
  return useMutation({
    ...useStorageRefresh(),
    mutationFn: ({
      bucket,
      key,
      destinationBucket,
      destinationKey,
    }: {
      bucket: string;
      key: string;
      destinationBucket: string;
      destinationKey?: string;
    }) => api.storage.moveObject(bucket, key, destinationBucket, destinationKey),
  });
}

export function useUpdateObjectMetadata() {
  return useMutation({
    ...useStorageRefresh(),
    mutationFn: ({
      bucket,
      key,
      metadata,
    }: {
      bucket: string;
      key: string;
      metadata: R2MetadataUpdate;
    }) => api.storage.updateObjectMetadata(bucket, key, metadata),
  });
}

/** Set or clear a file's note (a hook, as every other storage write). */
export function useSetObjectComment() {
  return useMutation({
    ...useStorageRefresh(),
    mutationFn: ({
      bucket,
      key,
      comment,
      expectedComment,
    }: {
      bucket: string;
      key: string;
      comment: string | null;
      expectedComment: string | null;
    }) => api.storage.setComment(bucket, key, comment, expectedComment),
  });
}

/**
 * The routes serving one R2 object (Storage's "Associated Routes"), shown
 * through the pending-route store as the listings are (v1.41.1): a route this
 * session saved shows its answer (so "View in Routes" opens the editor on the
 * saved `updatedAt`), one it deleted or moved away is hidden, and one whose
 * saved answer no longer serves the object (its target, bucket or type
 * changed) is dropped by the Worker's own match (`routeR2ObjectId`). A route
 * that newly serves it shows on the refetch. `unreadable` is how many stored
 * routes could not be read, so whether they use the object is not known.
 * `isPaused`: offline, so `data` is an earlier answer, or none.
 */
export function useRoutesByTarget(bucket: string, target: string) {
  const view = usePendingRouteView();
  const select = useCallback(
    ({ routes: rows, unreadable }: { routes: RouteWithDomain[]; unreadable: number }) => {
      const object = r2ObjectId(bucket, target);
      // The Worker's two rules (matchRoutesByR2Target, v1.48.0): a route
      // serves the object, or shows it as its link-preview image
      const serves = (route: RouteWithDomain) =>
        route.type === 'r2' && routeR2ObjectId(route) === object;
      const namesImage = (route: RouteWithDomain) =>
        route.type === 'r2' &&
        route.previewImageBucket === bucket &&
        isPreviewImageBucket(bucket) &&
        route.previewImageKey === target;
      // A saved route still belongs here when either holds, and its labels
      // are derived again: the store's saved answer is a plain route, with
      // no `usage` or `previewImage`
      const routes = view
        .projectRows(rows, route => serves(route) || namesImage(route))
        .map(route => {
          // A server row neither rule explains here (the bundle's map may
          // lag the Worker's) keeps the labels the Worker gave it
          if (!serves(route) && !namesImage(route)) return route;
          const { usage: _usage, previewImage: _flag, ...plain } = route;
          return {
            ...plain,
            usage: serves(route) ? ('file' as const) : ('preview-image' as const),
            ...(namesImage(route) ? { previewImage: true as const } : {}),
          };
        });
      return { routes, unreadable };
    },
    [view, bucket, target],
  );
  const { data, isPending, isPaused, error, refetch, isFetching } = useQuery({
    queryKey: routeKeys.byTarget(bucket, target),
    queryFn: () => api.routes.byTarget(bucket, target),
    select,
    enabled: !!bucket && !!target,
  });
  return {
    data: data?.routes,
    unreadable: data?.unreadable ?? 0,
    isPending,
    isPaused,
    error,
    refetch,
    isFetching,
  };
}

export function usePurgeCache() {
  return useMutation({
    mutationFn: ({ bucket, key }: { bucket: string; key: string }) =>
      api.storage.purgeCache(bucket, key),
  });
}
