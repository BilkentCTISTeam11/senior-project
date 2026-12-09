import { ChatTools } from '../../src/ai/chat/tools';
import { withCatalogRuntime, type CatalogRuntime } from '../../scripts/lib/catalog-runtime';
export async function withSearchRuntime<T>(run: (runtime: CatalogRuntime & { tools: ChatTools }) => Promise<T>): Promise<T> {
  return withCatalogRuntime((runtime) => run({ ...runtime, tools: new ChatTools(runtime.products, runtime.prisma) }));
}
