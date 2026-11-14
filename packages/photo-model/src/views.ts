/** The six overall views of a model, in the order they are rendered, laid out on a sheet and shown. */
export const VIEW_NAMES = ['front', 'front_left', 'front_right', 'left', 'top_front', 'back_left'] as const;
export type ViewName = (typeof VIEW_NAMES)[number];
