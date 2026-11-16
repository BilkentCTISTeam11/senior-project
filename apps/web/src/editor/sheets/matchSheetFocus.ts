/**
 * Phone review sheet: at the collapsed stop (33 %) the rows are one compact line each so the list shows its header and at least two rows;
 * the row in focus (the one the user tapped) and any open question keep their full body. At the taller stop every row is full.
 */
export const isCompactRow = (collapsed: boolean, focused: boolean): boolean => collapsed && !focused;
