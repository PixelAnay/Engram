/**
 * ui/ModelSuggest.ts
 *
 * Searchable model list attached to the Model text field in settings.
 * Clicking the field shows every model the provider offers; typing filters
 * the list. Any ID can still be typed by hand for models the server does not
 * list.
 */

import { AbstractInputSuggest, type App } from 'obsidian';

export class ModelSuggest extends AbstractInputSuggest<string> {
  private models: string[] = [];
  /** The value the field held when the list was opened: show everything, not just that match. */
  private committed = '';

  constructor(
    app: App,
    private readonly fieldEl: HTMLInputElement,
    private readonly onPick: (model: string) => void
  ) {
    super(app, fieldEl);
    this.limit = 0; // OpenRouter offers hundreds of models; render them all
    // Clicking an already-focused field reopens the list
    fieldEl.addEventListener('click', () => {
      this.committed = fieldEl.value.trim();
      fieldEl.dispatchEvent(new Event('input'));
    });
    fieldEl.addEventListener('focus', () => { this.committed = fieldEl.value.trim(); });
  }

  setModels(models: string[]): void {
    this.models = models;
  }

  protected getSuggestions(query: string): string[] {
    const q = query.trim().toLowerCase();
    if (!q || q === this.committed.toLowerCase()) return this.models;
    const terms = q.split(/\s+/);
    return this.models.filter(id => {
      const lower = id.toLowerCase();
      return terms.every(t => lower.includes(t));
    });
  }

  renderSuggestion(model: string, el: HTMLElement): void {
    el.setText(model);
    if (model === this.committed) el.addClass('engram-model-suggest-current');
  }

  selectSuggestion(model: string): void {
    this.setValue(model);
    this.committed = model;
    this.onPick(model);
    this.close();
  }
}
