import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { renderChatText } from './renderChatText';

describe('renderChatText', () => {
  it('renders plain text inside a paragraph', () => {
    render(<div data-testid="out">{renderChatText('Just some plain text.')}</div>);
    const out = screen.getByTestId('out');
    expect(out.querySelector('p')).not.toBeNull();
    expect(out).toHaveTextContent('Just some plain text.');
  });

  it('turns **bold** spans into <strong> with no literal asterisks leaking through', () => {
    render(<div data-testid="out">{renderChatText('The **temperature** is high.')}</div>);
    const out = screen.getByTestId('out');

    const strong = out.querySelector('strong');
    expect(strong).not.toBeNull();
    expect(strong).toHaveTextContent('temperature');

    // The whole rendered text should read naturally with no raw markdown markers.
    expect(out.textContent).toBe('The temperature is high.');
    expect(out.textContent).not.toContain('**');
  });

  it('renders a "- " block as a bulleted <ul>/<li> list', () => {
    render(<div data-testid="out">{renderChatText('- first item\n- second item')}</div>);
    const out = screen.getByTestId('out');

    const ul = out.querySelector('ul');
    expect(ul).not.toBeNull();

    const items = out.querySelectorAll('li');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('first item');
    expect(items[1]).toHaveTextContent('second item');
    // The bullet marker itself must not survive into the item text.
    expect(items[0].textContent).not.toContain('-');
  });

  it('applies inline bold formatting inside list items too', () => {
    render(<div data-testid="out">{renderChatText('- watch the **flow rate**')}</div>);
    const out = screen.getByTestId('out');

    const li = out.querySelector('li');
    expect(li).not.toBeNull();
    expect(li?.querySelector('strong')).toHaveTextContent('flow rate');
    expect(li?.textContent).toBe('watch the flow rate');
  });

  it('folds a wrapped continuation line into the previous list item', () => {
    render(<div data-testid="out">{renderChatText('- Title line\n  more detail')}</div>);
    const out = screen.getByTestId('out');

    const items = out.querySelectorAll('li');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent('Title line more detail');
  });
});
