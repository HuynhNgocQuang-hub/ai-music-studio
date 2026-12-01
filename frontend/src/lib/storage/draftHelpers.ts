import type { ProjectState } from '../../types/project.ts';

export interface DraftLike {
  project_id: string;
  state: ProjectState;
  updated_at: string;
  dirty: boolean;
  size_bytes: number;
}

export function isTrivialUntitledDraft(draft: Pick<DraftLike, 'state'>): boolean {
  const title = draft.state.title || draft.state.config?.title || '';
  const isUntitled = title === 'Untitled Session' || title === 'Untitled Project';
  if (!isUntitled) return false;

  const hasRaw = Boolean(draft.state.audio_assets?.raw_input_ref);
  const drumNotes = draft.state.tracks?.drums?.notes?.length ?? 0;
  const harmonyNotes = draft.state.tracks?.harmony?.notes?.length ?? 0;
  const bassNotes = draft.state.tracks?.bass?.notes?.length ?? 0;
  const leadNotes = draft.state.tracks?.lead?.notes?.length ?? 0;
  const vocalClips = draft.state.tracks?.vocal?.clips?.length ?? 0;
  const textureClips = draft.state.tracks?.texture?.clips?.length ?? 0;

  return (
    !hasRaw &&
    drumNotes === 0 &&
    harmonyNotes === 0 &&
    bassNotes === 0 &&
    leadNotes === 0 &&
    vocalClips === 0 &&
    textureClips === 0
  );
}

/**
 * Selects the newest meaningful draft only if that latest draft itself is dirty.
 * Prevents older abandoned dirty drafts from resurrecting the unsaved banner
 * once the user has saved or cleanly loaded a newer session.
 */
export function selectLatestRestorableDraft<T extends DraftLike>(draftsSortedDesc: T[]): T | null {
  const meaningful = draftsSortedDesc.filter((d) => !isTrivialUntitledDraft(d));
  if (meaningful.length === 0) return null;
  const latest = meaningful[0];
  return latest.dirty ? latest : null;
}
