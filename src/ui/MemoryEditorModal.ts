/**
 * ui/MemoryEditorModal.ts
 *
 * Shows the memory file in an editable text box. The file lives in the plugin
 * folder, outside the vault index, so Obsidian cannot open it as a note.
 */

import { Modal, Notice } from 'obsidian';
import type { App } from 'obsidian';
import type { MemoryManager } from '../memory/MemoryManager';

class MemoryEditorModal extends Modal {
  constructor(app: App, private memory: MemoryManager, private initial: string) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.titleEl.setText('Your memory');
    contentEl.addClass('engram-memory-editor');

    contentEl.createEl('p', {
      text:
        'Each line starting with "- [date|id]" is one remembered fact. Edit the text, or delete a line to forget it. ' +
        'Keep the "[date|id]" part of a line unchanged.',
      cls: 'setting-item-description',
    });

    const area = contentEl.createEl('textarea', { cls: 'engram-memory-editor-text' });
    area.value = this.initial;
    area.rows = 18;
    area.spellcheck = false;

    const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
    const save = buttons.createEl('button', { text: 'Save', cls: 'mod-cta' });
    const cancel = buttons.createEl('button', { text: 'Cancel' });

    cancel.addEventListener('click', () => this.close());
    save.addEventListener('click', () => {
      void (async () => {
        save.disabled = true;
        const result = await this.memory.saveRaw(area.value);
        if (result.ok) {
          new Notice('Engram: memory saved.');
          this.close();
        } else {
          new Notice(`Engram: could not save memory: ${result.ok ? '' : result.message ?? result.reason}`);
          save.disabled = false;
        }
      })();
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export async function showMemoryEditor(app: App, memory: MemoryManager): Promise<void> {
  const text = await memory.loadForEditing();
  new MemoryEditorModal(app, memory, text).open();
}
