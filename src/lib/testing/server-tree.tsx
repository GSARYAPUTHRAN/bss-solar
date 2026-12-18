import { cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";

/**
 * For unit tests of a server page that streams sections: render the tree the
 * way the server would, awaiting every async server component (at any depth,
 * inside Suspense too) so the browser-side render has nothing left to await.
 * A section whose component throws renders as a component that throws, for
 * the nearest error boundary to catch, as a streamed error would be.
 */
export async function resolveServerTree(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map(resolveServerTree));
  if (!isValidElement(node)) return node;
  const { type, props } = node as ReactElement<{ children?: ReactNode }>;
  if (typeof type === "function" && type.constructor.name === "AsyncFunction") {
    try {
      return await resolveServerTree(await (type as (p: object) => Promise<ReactNode>)(props));
    } catch (error) {
      return <Rethrow error={error} />;
    }
  }
  if (props && props.children !== undefined) {
    const children = props.children;
    const resolved = await resolveServerTree(children);
    return Array.isArray(resolved)
      ? cloneElement(node, undefined, ...resolved)
      : cloneElement(node, undefined, resolved);
  }
  return node;
}

function Rethrow({ error }: { error: unknown }): never {
  throw error;
}
