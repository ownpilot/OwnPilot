import { lazy, Suspense, useLayoutEffect, useRef } from 'react';
import { X } from './icons';

const CustomizePage = lazy(() =>
  import('../pages/CustomizePage').then((module) => ({ default: module.CustomizePage }))
);

interface MainMenuProps {
  isMobile: boolean;
  onClose: () => void;
  onBackdropClick: (event: React.MouseEvent) => void;
  onNavigate: () => void;
}

export function MainMenu({ isMobile, onClose, onBackdropClick, onNavigate }: MainMenuProps) {
  const dialogRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const previousFocus = document.activeElement;
    dialogRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const controls = dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]'
      );
      if (!controls?.length) return;
      const first = controls[0]!;
      const last = controls[controls.length - 1]!;
      if (!dialogRef.current?.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      const focusStayedInside =
        document.activeElement === document.body ||
        dialogRef.current?.contains(document.activeElement);
      if (focusStayedInside && previousFocus instanceof HTMLElement && previousFocus.isConnected)
        previousFocus.focus();
    };
  }, [onClose]);

  return (
    <>
      <div
        className="absolute inset-0 z-30 bg-black/30"
        onClick={onBackdropClick}
        aria-hidden="true"
        data-testid="main-menu-backdrop"
      />
      <div
        id="main-menu"
        ref={dialogRef}
        role="dialog"
        aria-label="Main menu"
        aria-modal="true"
        className={`absolute inset-y-2 z-40 flex min-w-0 flex-col overflow-hidden rounded-2xl border border-border bg-bg-secondary shadow-2xl dark:border-dark-border dark:bg-dark-bg-secondary ${isMobile ? 'inset-x-2' : 'left-[5.5rem] w-[42rem] max-w-[calc(100%_-_6rem)]'}`}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-3 dark:border-dark-border">
          <div>
            <h2 className="text-sm font-semibold text-text-primary dark:text-dark-text-primary">
              Main menu
            </h2>
            <p className="text-xs text-text-muted dark:text-dark-text-muted">
              Find a page or keep your favorites close.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close main menu"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-text-muted hover:bg-bg-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary dark:hover:bg-dark-bg-tertiary dark:hover:text-dark-text-primary"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <Suspense fallback={<div className="p-4 text-sm text-text-muted">Loading menu...</div>}>
          <CustomizePage onNavigate={onNavigate} autoFocusSearch />
        </Suspense>
      </div>
    </>
  );
}
