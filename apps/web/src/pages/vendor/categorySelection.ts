import type { CategoryNode } from '../../catalog/categories.api';

export function nodeAtPath(tree: CategoryNode[], path: string[], level: number): CategoryNode | undefined {
  let options = tree;
  let node: CategoryNode | undefined;
  for (let index = 0; index <= level; index += 1) {
    node = options.find((option) => option.id === path[index]);
    if (!node) return undefined;
    options = node.children;
  }
  return node;
}

export function categoryOptions(tree: CategoryNode[], path: string[], level: number): CategoryNode[] {
  if (level === 0) return tree;
  return nodeAtPath(tree, path, level - 1)?.children ?? [];
}


/** Include the root picker and each populated child level on the chosen path. */
export function categoryLevels(tree: CategoryNode[], path: string[]): CategoryNode[][] {
  const levels = [tree];
  for (let level = 1; level <= path.length; level += 1) {
    const options = categoryOptions(tree, path, level);
    if (options.length === 0) break;
    levels.push(options);
  }
  return levels;
}
