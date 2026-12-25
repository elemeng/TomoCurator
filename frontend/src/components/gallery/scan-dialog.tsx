'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { fetchUserHome } from '@/lib/api';
import type { ScanConfig } from '@/lib/types';
import { Button } from '@/components/arc/button/button';
import { Input } from '@/components/arc/input/input';
import { Icon } from '@/components/arc/lib/icons';
import { Folder01Icon } from '@hugeicons/core-free-icons';
import { Dialog, DialogContent } from '@/components/arc/dialog/dialog';
import { FileBrowser } from './file-browser';

const STORAGE_KEY = 'ts_scan_config';

function loadPersistedConfig(): Partial<ScanConfig> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return JSON.parse(saved);
  } catch (e) {
    console.warn("Failed to load persisted scan config:", e);
  }
  return {};
}

function savePersistedConfig(config: ScanConfig) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch (e) {
    console.warn("Failed to persist scan config:", e);
  }
}

interface ScanDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onScan: (config: ScanConfig) => Promise<void>;
}

type DirField = 'mdoc_dir' | 'image_dir' | 'png_dir';

const DEFAULTS: ScanConfig = {
  mdoc_dir: '',
  image_dir: '',
  png_dir: '',
};

export function ScanDialog({ open, onOpenChange, onScan }: ScanDialogProps) {
  const [config, setConfig] = useState<ScanConfig>(() => ({
    ...DEFAULTS,
    ...loadPersistedConfig(),
  }));
  const [isScanning, setIsScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [browserTarget, setBrowserTarget] = useState<DirField | null>(null);
  const hasInitialized = useRef(false);

  // Persist config changes
  useEffect(() => {
    if (hasInitialized.current) {
      savePersistedConfig(config);
    }
  }, [config]);

  // Fill in user home for empty fields on first open
  useEffect(() => {
    if (open && !hasInitialized.current) {
      hasInitialized.current = true;
      const persisted = loadPersistedConfig();
      // Only fetch user home if no persisted config at all
      if (!persisted.mdoc_dir) {
        fetchUserHome()
          .then((home) => {
            setConfig((prev) => ({
              ...prev,
              mdoc_dir: prev.mdoc_dir || home,
              image_dir: prev.image_dir || home,
              png_dir: prev.png_dir || home,
            }));
          })
          .catch((e) => {
            console.warn("Failed to fetch user home directory:", e);
          });
      }
    }
  }, [open]);

  const updateField = useCallback((field: DirField | string, value: string | number) => {
    setConfig((prev) => ({ ...prev, [field]: value }));
  }, []);

  const openBrowser = useCallback((field: DirField) => {
    setBrowserTarget(field);
  }, []);

  const handleBrowserSelect = useCallback((path: string) => {
    if (browserTarget) {
      setConfig((prev) => ({ ...prev, [browserTarget]: path }));
      setBrowserTarget(null);
    }
  }, [browserTarget]);

  const handleScan = useCallback(async () => {
    setIsScanning(true);
    setError(null);
    try {
      await onScan(config);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Scan failed');
    } finally {
      setIsScanning(false);
    }
  }, [config, onScan]);

  const dirLabel = (field: DirField) => {
    switch (field) {
      case 'mdoc_dir': return 'MDOC Directory';
      case 'image_dir': return 'Image Directory';
      case 'png_dir': return 'Preview Output Directory';
    }
  };

  const dirPlaceholder = (field: DirField) => {
    switch (field) {
      case 'mdoc_dir': return '/path/to/mdoc/files';
      case 'image_dir': return '/path/to/image/files';
      case 'png_dir': return '/path/to/png/cache';
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          title="LoadTomo"
          description="Directories containing mdoc files, MRC images, and preview output."
          className="max-w-[32rem]"
        >
          <div className="flex flex-col gap-[var(--space-4)]">
            {error && (
              <div
                role="alert"
                className="rounded-[var(--radius-control)] border border-[var(--danger)] bg-[color-mix(in_oklab,var(--danger)_10%,var(--surface))] p-[var(--space-3)] text-[length:var(--text-sm)] text-[var(--danger)]"
              >
                {error}
              </div>
            )}

            {(['mdoc_dir', 'image_dir', 'png_dir'] as DirField[]).map((field) => (
              <div key={field} className="flex items-end gap-[var(--space-2)]">
                <div className="min-w-0 flex-1">
                  <Input
                    id={field}
                    label={dirLabel(field)}
                    value={config[field]}
                    onChange={(e) => updateField(field, e.target.value)}
                    placeholder={dirPlaceholder(field)}
                  />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  iconOnly
                  onClick={() => openBrowser(field)}
                  aria-label={`Browse for ${dirLabel(field)}`}
                  title={`Browse for ${dirLabel(field)}`}
                  style={{ height: "var(--control-height-md)", width: "var(--control-height-md)" }}
                >
                  <Icon icon={Folder01Icon} size={16} />
                </Button>
              </div>
            ))}

            <div className="flex justify-end gap-[var(--space-2)]">
              <Button variant="secondary" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button onClick={handleScan} loading={isScanning}>
                {isScanning ? 'Scanning...' : 'Scan'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* File Browser Dialog */}
      <FileBrowser
        open={browserTarget !== null}
        onOpenChange={(open) => { if (!open) setBrowserTarget(null); }}
        onSelect={handleBrowserSelect}
        initialPath={browserTarget ? config[browserTarget] : undefined}
        title={browserTarget ? `Select ${dirLabel(browserTarget)}` : 'Select Directory'}
      />
    </>
  );
}
