import type { ProjectState, RemixOrigin } from '../../types/project.ts';

export function isForeignReadOnlyProject(
  state: { owner_id?: string | null },
  currentUserId: string,
  collabCode?: string | null
): boolean {
  if (collabCode && collabCode.trim().length > 0) {
    return false;
  }
  const owner = state.owner_id;
  return Boolean(owner && owner.startsWith('u_') && owner !== currentUserId);
}

export function buildAutoClonedProject(
  source: ProjectState,
  currentUserId: string
): ProjectState {
  const newId = `remix_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const baseTitle = source.title || source.config?.title || source.project_id;
  const nextTitle = baseTitle.endsWith('(Remix)') ? baseTitle : `${baseTitle} (Remix)`;

  const remixedFrom: RemixOrigin = source.remixed_from ?? {
    project_id: source.project_id,
    share_slug: source.share_slug || '',
    title: baseTitle,
    ...(source.owner_id ? { owner_id: source.owner_id } : {}),
  };

  return {
    ...source,
    project_id: newId,
    title: nextTitle,
    config: {
      ...source.config,
      title: nextTitle,
    },
    owner_id: currentUserId,
    visibility: 'private',
    share_slug: null,
    published_at: null,
    version: 1,
    source: 'draft',
    remixed_from: remixedFrom,
  };
}
