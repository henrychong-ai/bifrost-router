import type { FeedbackListParams, TriageFeedbackInput } from '@bifrost/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api-client';

export const feedbackKeys = {
  all: ['feedback'] as const,
  lists: ['feedback', 'list'] as const,
  list: (params?: FeedbackListParams) => ['feedback', 'list', { ...params }] as const,
  detail: (id: string) => ['feedback', 'detail', id] as const,
};

/** List feedback (the single admin sees all). */
export function useFeedbackList(params?: FeedbackListParams) {
  return useQuery({
    queryKey: feedbackKeys.list(params),
    queryFn: () => api.feedback.list(params),
    placeholderData: keepPreviousData,
  });
}

/** Fetch a single feedback item (triage detail view). */
export function useFeedbackItem(id: string | null) {
  return useQuery({
    queryKey: feedbackKeys.detail(id ?? ''),
    queryFn: () => api.feedback.get(id as string),
    enabled: !!id,
  });
}

export function useSubmitFeedback() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (formData: FormData) => api.feedback.submit(formData),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: feedbackKeys.all }),
  });
}

export function useTriageFeedback() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: TriageFeedbackInput }) =>
      api.feedback.triage(id, patch),
    // Also after an error: the change may be stored. Not waited for, so the
    // answer is shown at once
    onSettled: () => void queryClient.invalidateQueries({ queryKey: feedbackKeys.all }),
  });
}

/**
 * Delete an item. Only the lists are read again: the item itself is gone, and
 * reading it would answer 404. Its caller drops it once nothing shows it
 * ({@link useForgetFeedbackItem}).
 */
export function useDeleteFeedback() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.feedback.remove(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: feedbackKeys.lists }),
  });
}

/** Drop a deleted item from the cache, after the view that showed it was closed. */
export function useForgetFeedbackItem() {
  const queryClient = useQueryClient();
  return (id: string) => queryClient.removeQueries({ queryKey: feedbackKeys.detail(id) });
}
