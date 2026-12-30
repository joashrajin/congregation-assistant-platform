export function Fragment(props: { children?: unknown }) {
  return props.children;
}

export function jsx(type: unknown, props: Record<string, unknown>) {
  return { type, props };
}

export const jsxs = jsx;
export const jsxDEV = jsx;
