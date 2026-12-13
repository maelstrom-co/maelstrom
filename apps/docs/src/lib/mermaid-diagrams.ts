import { render } from 'pele';
import type { MdastPluginDefinition } from 'satteri';

export function mermaidDiagrams(): MdastPluginDefinition {
  let count = 0;
  return {
    name: 'mermaid-diagrams',
    code(node, { sourceFormat }) {
      if (node.lang !== 'mermaid') return;
      const { svg } = render(node.value, { idPrefix: `diagram-${++count}` });
      const source = node.value
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;');
      const contents = `${svg}<pre hidden><code class="language-mermaid">${source}</code></pre>`;
      if (sourceFormat === 'markdown') {
        return {
          type: 'html',
          value: `<div class="docs-diagram">${contents}</div>`,
        };
      }
      // Pass literal HTML to Astro so MDX preserves indentation and braces.
      return {
        type: 'mdxJsxFlowElement',
        name: 'div',
        attributes: [
          { type: 'mdxJsxAttribute', name: 'class', value: 'docs-diagram' },
          { type: 'mdxJsxAttribute', name: 'set:html', value: contents },
        ],
        children: [],
      };
    },
  };
}
