import type { GallerySettings } from '@bifrost/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api-client';
import { isUncertainAnswer } from '@/lib/api-error';

const galleryKeys = {
  all: ['gallery'] as const,
  preview: (domain: string) => ['gallery', 'preview', domain] as const,
};

/** The link galleries. Read again on every visit: links change elsewhere. */
export function useGalleries() {
  return useQuery({
    queryKey: galleryKeys.all,
    queryFn: () => api.gallery.list(),
    staleTime: 0,
  });
}

/** The page of one domain as a visitor would get it; read anew each time it is opened. */
export function useGalleryPreview(domain: string | null) {
  return useQuery({
    queryKey: galleryKeys.preview(domain ?? ''),
    queryFn: () => api.gallery.preview(domain ?? ''),
    enabled: domain !== null,
    staleTime: 0,
    gcTime: 0,
  });
}

/** Change a gallery's switches. */
export function useUpdateGallerySettings() {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: galleryKeys.all });
  return useMutation({
    mutationFn: ({ domain, changes }: { domain: string; changes: Partial<GallerySettings> }) =>
      api.gallery.updateSettings(domain, changes),
    onSuccess: refresh,
    // One that may have been carried out is read again
    onError: error => {
      if (isUncertainAnswer(error)) void refresh();
    },
  });
}
