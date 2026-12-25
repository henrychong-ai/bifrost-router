import { ownEntry } from '@bifrost/shared';
import {
  ArrowRightLeft,
  ArrowUpRight,
  CircleHelp,
  Download,
  FileEdit,
  FolderEdit,
  Globe,
  Layers,
  LayoutList,
  type LucideIcon,
  MessageSquare,
  MessageSquarePlus,
  Pencil,
  Plus,
  QrCode,
  Replace,
  RotateCcw,
  Settings,
  ToggleLeft,
  Trash2,
  Upload,
} from 'lucide-react';
import { createElement } from 'react';
import type { AuditAction } from '@/lib/schemas';

const ACTION_ICONS: Record<AuditAction, LucideIcon> = {
  create: Plus,
  update: Pencil,
  delete: Trash2,
  toggle: ToggleLeft,
  seed: Layers,
  migrate: ArrowRightLeft,
  transfer: ArrowUpRight,
  r2_upload: Upload,
  r2_delete: Trash2,
  r2_rename: FolderEdit,
  r2_move: ArrowRightLeft,
  r2_replace: Replace,
  r2_metadata_update: FileEdit,
  r2_cache_purge: RotateCcw,
  r2_comment_update: MessageSquare,
  r2_download: Download,
  feedback_create: MessageSquarePlus,
  feedback_triage: Pencil,
  feedback_delete: Trash2,
  r2_object_create: Globe,
  r2_object_delete: Globe,
  cf_config_change: Settings,
  qr_create: QrCode,
  qr_update: QrCode,
  qr_delete: QrCode,
  gallery_settings_update: LayoutList,
};

export function AuditActionIcon({
  action,
  className,
}: {
  /** An action this dashboard does not know shows a neutral icon */
  action: string;
  className?: string;
}): React.ReactElement {
  return createElement(ownEntry(ACTION_ICONS, action) ?? CircleHelp, {
    className: className ?? 'size-3',
  });
}
