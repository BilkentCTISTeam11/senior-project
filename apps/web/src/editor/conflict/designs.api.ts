import { api } from '../../api/client';
import { type DesignView } from '../editor.api';

/** One row of `GET /designs`: no scene, so asking for the current version is cheap. */
export type DesignHead = Pick<DesignView, 'id' | 'name' | 'version' | 'itemCount' | 'updatedAt'>;

/** The version the server holds now, or null when the design is gone. */
export const fetchDesignHead = async (roomId: string, designId: string): Promise<DesignHead | null> =>
  (await api<DesignHead[]>(`/designs?roomId=${roomId}`)).find((design) => design.id === designId) ?? null;

export const duplicateDesign = (id: string) => api<DesignView>(`/designs/${id}/duplicate`, { method: 'POST' });
export const deleteDesign = (id: string) => api<void>(`/designs/${id}`, { method: 'DELETE' });
