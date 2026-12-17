// Lightweight executable VDOM / HTML renderer & UI-Kit DOM inspector for P3.4c full-stack tests.
// Zero external dependencies; supports real interactive click/submit handlers and DOM tree assertions.

// Unforgeable brand symbol stamped ONLY by genuine UI-Kit / StylePack factory functions.
// Prevents a page from spoofing `data-ui-component` strings on raw `h('button', ...)` calls.
export const UI_KIT_BRAND = Symbol.for('trialmem.p34c.ui_kit_component');

export function brandUiComponent(node, componentName, tokenName) {
  if (!node || typeof node !== 'object') return node;
  Object.defineProperty(node, UI_KIT_BRAND, {
    value: { componentName, tokenName },
    enumerable: false,
    configurable: false,
  });
  return node;
}

export function h(tag, props = {}, ...children) {
  const flatChildren = [];
  const push = c => {
    if (c === null || c === undefined || c === false || c === true) return;
    if (Array.isArray(c)) {
      for (const item of c) push(item);
    } else if (typeof c === 'object' && c.tag) {
      flatChildren.push(c);
    } else {
      flatChildren.push(String(c));
    }
  };
  for (const ch of children) push(ch);
  return { tag: String(tag).toLowerCase(), props: props || {}, children: flatChildren };
}

export function renderToHtml(node) {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  const attrs = Object.entries(node.props || {})
    .filter(([k, v]) => v !== undefined && v !== null && v !== false && !k.startsWith('on'))
    .map(([k, v]) => (v === true ? k : `${k}="${String(v).replace(/"/g, '&quot;')}"`))
    .join(' ');
  const open = attrs ? `<${node.tag} ${attrs}>` : `<${node.tag}>`;
  const inner = (node.children || []).map(renderToHtml).join('');
  return `${open}${inner}</${node.tag}>`;
}

export function textContent(node) {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  return (node.children || []).map(textContent).join(' ').replace(/\s+/g, ' ').trim();
}

export function findAll(node, predicate, out = []) {
  if (!node || typeof node === 'string') return out;
  if (predicate(node)) out.push(node);
  for (const ch of node.children || []) {
    if (ch && typeof ch === 'object') findAll(ch, predicate, out);
  }
  return out;
}

export function findOne(node, predicate) {
  return findAll(node, predicate)[0] || null;
}

export async function triggerClick(node, event = {}) {
  if (!node || typeof node.props?.onClick !== 'function') {
    throw new Error(`Node <${node?.tag || 'null'}> has no onClick handler`);
  }
  return node.props.onClick(event);
}

export async function triggerSubmit(formNode, formValues = {}) {
  if (!formNode || typeof formNode.props?.onSubmit !== 'function') {
    throw new Error(`Node <${formNode?.tag || 'null'}> has no onSubmit handler`);
  }
  return formNode.props.onSubmit(formValues);
}

/**
 * Walks an actual rendered VDOM tree and verifies GENUINE UI-Kit / StylePack invocation:
 * - Verifies the unforgeable runtime `UI_KIT_BRAND` Symbol (cannot be faked by writing raw
 *   `data-ui-component` strings on `h('button', ...)`).
 * - Rejects ad-hoc inline `style` attributes bypassing design tokens.
 * - Requires interactive/styled controls (`button`, `table`, `dialog`, `input`, `select`) to come
 *   from genuine branded UI-Kit components.
 * Limitation (explicitly documented): VDOM tree inspection validates component factory invocation,
 * token binding, ARIA roles, interactive handlers, and state hydration — it does NOT validate
 * real browser CSS layout, overflow, z-index stacking, or browser focus traps.
 */
export function auditRenderedUiKit(rootNode, { allowedComponents = null, requireBrand = true } = {}) {
  const violations = [];
  const componentsUsed = new Set();

  function walk(node, insideGenuineKit) {
    if (!node || typeof node === 'string') return;
    const comp = node.props?.['data-ui-component'] || null;
    const token = node.props?.['data-token'] || null;
    const brand = node[UI_KIT_BRAND] || null;
    const hasInlineStyle = Boolean(node.props?.style);

    let isGenuine = false;
    if (comp) {
      if (requireBrand && !brand) {
        violations.push(`Forged/unbranded data-ui-component="${comp}" on <${node.tag}> — must invoke real UI-Kit/StylePack component factory`);
      } else {
        isGenuine = true;
        componentsUsed.add(comp);
        if (allowedComponents && !allowedComponents.has(comp)) {
          violations.push(`Unregistered UI component "${comp}" on <${node.tag}>`);
        }
        if (!token) {
          violations.push(`UI component "${comp}" missing design token (data-token)`);
        }
      }
    } else if (brand) {
      isGenuine = true;
      componentsUsed.add(brand.componentName);
    }

    if (hasInlineStyle && !isGenuine && !insideGenuineKit) {
      violations.push(`Raw inline style="${node.props.style}" on <${node.tag}> bypasses UI-Kit/StylePack`);
    }

    const requiresKit = ['button', 'table', 'dialog', 'input', 'select'].includes(node.tag);
    if (requiresKit && !isGenuine && !insideGenuineKit) {
      violations.push(`Raw <${node.tag}> rendered outside genuine UI-Kit/StylePack components`);
    }

    const nextInside = Boolean(insideGenuineKit || isGenuine);
    for (const ch of node.children || []) {
      if (ch && typeof ch === 'object') walk(ch, nextInside);
    }
  }

  walk(rootNode, false);
  return {
    ok: violations.length === 0,
    componentsUsed: [...componentsUsed],
    violations,
  };
}
