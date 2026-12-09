export class RunnerForm {
  static fields(event: SubmitEvent): FormData | null {
    event.preventDefault();
    return event.currentTarget instanceof HTMLFormElement ? new FormData(event.currentTarget) : null;
  }

  static text(fields: FormData, name: string): string {
    return String(fields.get(name) ?? '');
  }

  static entries(fields: FormData, name: string): string[] {
    return RunnerForm.text(fields, name)
      .split(/[\s,]+/)
      .filter(Boolean);
  }
}
