'use client';

import { useState, useEffect, useCallback } from 'react';
import { listDirectory } from '@/lib/api';
import { Button } from '@/components/arc/button/button';
import { SearchField } from '@/components/arc/search-field/search-field';
import { Icon } from '@/components/arc/lib/icons';
import { Dialog, DialogContent } from '@/components/arc/dialog/dialog';
import {
  ArrowUp01Icon,
  EyeIcon,
  EyeOffIcon,
  File01Icon,
  Folder01Icon,
  Home01Icon,
} from '@hugeicons/core-free-icons';

interface FileEntry {
  name: string;
  type: 'dir' | 'file';
}

interface FileBrowserProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (path: string) => void;
  initialPath?: string;
  title?: string;
}

export function FileBrowser({ open, onOpenChange, onSelect, initialPath, title }: FileBrowserProps) {
  const [currentPath, setCurrentPath] = useState(initialPath || '');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedDir, setSelectedDir] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);

  const loadDirectory = useCallback(async (path: string) => {
    setIsLoading(true);
    setError(null);
    try {
      const result = await listDirectory(path);
      setEntries(result);
      setCurrentPath(path);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load directory');
      setEntries([]);
    } finally {
      setIsLoading(false);
    }
  }, []);

  // Load initial path on open
  useEffect(() => {
    if (open) {
      const path = initialPath || '/';
      setSelectedDir(null);
      loadDirectory(path);
    }
  }, [open, initialPath, loadDirectory]);

  const navigateTo = useCallback((name: string) => {
    const newPath = currentPath === '/' ? `/${name}` : `${currentPath}/${name}`;
    setSelectedDir(newPath);
    loadDirectory(newPath);
  }, [currentPath, loadDirectory]);

  const navigateUp = useCallback(() => {
    const parts = currentPath.split('/').filter(Boolean);
    if (parts.length > 0) {
      parts.pop();
      const newPath = parts.length === 0 ? '/' : `/${parts.join('/')}`;
      setSelectedDir(newPath);
      loadDirectory(newPath);
    }
  }, [currentPath, loadDirectory]);

  const navigateHome = useCallback(() => {
    setSelectedDir('/');
    loadDirectory('/');
  }, [loadDirectory]);

  const breadcrumbs = currentPath === '/' ? [] : currentPath.split('/').filter(Boolean);

  const navigateToBreadcrumb = useCallback((index: number) => {
    const path = index === -1 ? '/' : `/${breadcrumbs.slice(0, index + 1).join('/')}`;
    setSelectedDir(path);
    loadDirectory(path);
  }, [breadcrumbs, loadDirectory]);

  // Filter and sort entries
  const filteredEntries = entries
    .filter((entry) => {
      if (!showHidden && entry.name.startsWith('.')) return false;
      if (searchTerm && !entry.name.toLowerCase().includes(searchTerm.toLowerCase())) return false;
      return true;
    })
    .sort((a, b) => {
      // Directories first
      if (a.type === 'dir' && b.type === 'file') return -1;
      if (a.type === 'file' && b.type === 'dir') return 1;
      return a.name.localeCompare(b.name);
    });

  const handleSelectDir = useCallback(() => {
    if (selectedDir) {
      onSelect(selectedDir);
      onOpenChange(false);
    }
  }, [selectedDir, onSelect, onOpenChange]);

  const rowSelected = (entry: FileEntry) => {
    const fullPath = currentPath === '/' ? `/${entry.name}` : `${currentPath}/${entry.name}`;
    return selectedDir === fullPath;
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={title || 'Select Directory'}
        description={currentPath || 'Root'}
        className="flex max-h-[min(600px,calc(100dvh-3rem))] max-w-[42rem] flex-col overflow-hidden"
      >
        <div className="flex min-h-0 flex-1 flex-col gap-[var(--space-3)]">
          {/* Search bar */}
          <div className="flex items-end gap-[var(--space-2)]">
            <div className="min-w-0 flex-1">
              <SearchField
                label="Filter files"
                placeholder="Filter files..."
                value={searchTerm}
                onValueChange={setSearchTerm}
              />
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setShowHidden(!showHidden)}
              title={showHidden ? 'Hide hidden files' : 'Show hidden files'}
              aria-label={showHidden ? 'Hide hidden files' : 'Show hidden files'}
              aria-pressed={showHidden}
              style={{ height: 'var(--control-height-md)' }}
            >
              <Icon icon={showHidden ? EyeOffIcon : EyeIcon} size={16} />
              Hidden
            </Button>
          </div>

          {/* Breadcrumb navigation */}
          <div className="flex flex-wrap items-center gap-[var(--space-1)] text-[length:var(--text-xs)]">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              onClick={navigateHome}
              aria-label="Go to root"
              title="Go to root"
            >
              <Icon icon={Home01Icon} size={16} />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              onClick={navigateUp}
              aria-label="Go to parent directory"
              title="Go to parent directory"
            >
              <Icon icon={ArrowUp01Icon} size={16} />
            </Button>
            <button
              type="button"
              className="cursor-pointer text-[var(--text-secondary)] hover:text-[var(--foreground)]"
              onClick={() => navigateToBreadcrumb(-1)}
            >
              /
            </button>
            {breadcrumbs.map((crumb, i) => (
              <span key={i} className="flex items-center gap-[var(--space-1)]">
                <span className="text-[var(--text-muted)]">/</span>
                <button
                  type="button"
                  className={`cursor-pointer hover:text-[var(--foreground)] ${
                    i === breadcrumbs.length - 1
                      ? 'font-medium text-[var(--foreground)]'
                      : 'text-[var(--text-secondary)]'
                  }`}
                  onClick={() => navigateToBreadcrumb(i)}
                >
                  {crumb}
                </button>
              </span>
            ))}
          </div>

          {/* File listing */}
          <div className="min-h-0 flex-1 overflow-auto rounded-[var(--radius-control)] border border-[var(--border)]">
            {error && (
              <div
                role="alert"
                className="m-[var(--space-3)] rounded-[var(--radius-control)] border border-[var(--danger)] bg-[color-mix(in_oklab,var(--danger)_10%,var(--surface))] p-[var(--space-3)] text-[length:var(--text-sm)] text-[var(--danger)]"
              >
                {error}
              </div>
            )}

            {isLoading ? (
              <div className="flex h-full items-center justify-center p-[var(--space-6)] text-[length:var(--text-sm)] text-[var(--text-muted)]">
                Loading...
              </div>
            ) : filteredEntries.length === 0 ? (
              <div className="flex h-full items-center justify-center p-[var(--space-6)] text-[length:var(--text-sm)] text-[var(--text-muted)]">
                {searchTerm ? `No files match "${searchTerm}"` : 'Directory is empty'}
              </div>
            ) : (
              <div className="grid grid-cols-1 p-[var(--space-2)]">
                {filteredEntries.map((entry) => (
                  <div
                    key={entry.name}
                    role="option"
                    aria-selected={rowSelected(entry)}
                    tabIndex={0}
                    className={`flex cursor-pointer items-center gap-[var(--space-3)] rounded-[var(--radius-sm)] px-[var(--space-3)] py-[var(--space-2)] text-left text-[length:var(--text-sm)] transition-colors hover:bg-[var(--surface-muted)] ${
                      rowSelected(entry) ? 'bg-[var(--accent-soft)]' : ''
                    }`}
                    onClick={() => {
                      const fullPath =
                        currentPath === '/'
                          ? `/${entry.name}`
                          : `${currentPath}/${entry.name}`;
                      setSelectedDir(fullPath);
                    }}
                    onDoubleClick={() => {
                      if (entry.type === 'dir') {
                        navigateTo(entry.name);
                      }
                    }}
                  >
                    <Icon
                      icon={entry.type === 'dir' ? Folder01Icon : File01Icon}
                      size={16}
                    />
                    <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                    {entry.type === 'dir' && (
                      <button
                        type="button"
                        className="shrink-0 cursor-pointer rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-[length:var(--text-xs)] text-[var(--link-accent)] hover:bg-[var(--accent-soft)]"
                        onClick={(e) => {
                          e.stopPropagation();
                          navigateTo(entry.name);
                        }}
                      >
                        Open
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-center justify-between gap-[var(--space-3)] border-t border-[var(--border)] pt-[var(--space-3)]">
            <span className="min-w-0 max-w-[60%] truncate text-[length:var(--text-xs)] text-[var(--text-muted)]">
              {selectedDir || 'No directory selected'}
            </span>
            <div className="flex shrink-0 gap-[var(--space-2)]">
              <Button variant="secondary" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button onClick={handleSelectDir} disabled={!selectedDir}>
                Select This Directory
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
