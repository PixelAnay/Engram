/**
 * ui/FolderPickerModal.ts
 *
 * Search-as-you-type list of the vault's folders. Used to choose where the backup
 * folder is created (vault root included) and which backup folder to import.
 */

import { App, FuzzySuggestModal, TFolder } from 'obsidian';

const ROOT_LABEL = '/ (vault root)';

export interface FolderPickerOptions {
  placeholder?: string;
  /** Offer the vault root as a choice. */
  includeRoot?: boolean;
  /** Keep only folders for which this returns true (given the folder's name). */
  nameFilter?: (name: string) => boolean;
}

export class FolderPickerModal extends FuzzySuggestModal<string> {
  constructor(app: App, private onChoose: (folderPath: string) => void, private opts: FolderPickerOptions = {}) {
    super(app);
    this.setPlaceholder(opts.placeholder ?? 'Choose where to create the backup folder…');
    this.setInstructions([{ command: '↑↓', purpose: 'navigate' }, { command: '↵', purpose: 'select' }, { command: 'esc', purpose: 'cancel' }]);
  }

  getItems(): string[] {
    const folders = this.app.vault
      .getAllLoadedFiles()
      .filter((f): f is TFolder => f instanceof TFolder && !f.isRoot() && !f.path.split('/').some(p => p.startsWith('.')))
      .filter(f => !this.opts.nameFilter || this.opts.nameFilter(f.name))
      .map(f => f.path)
      .sort((a, b) => a.localeCompare(b));
    return this.opts.includeRoot === false ? folders : ['', ...folders];
  }

  getItemText(path: string): string {
    return path === '' ? ROOT_LABEL : path;
  }

  onChooseItem(path: string): void {
    this.onChoose(path);
  }
}
