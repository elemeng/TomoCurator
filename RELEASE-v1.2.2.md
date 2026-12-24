# CryoET Tilt Series Curator v1.2.2

### 📦 Download
- `TomoCurator-v1.2.2.tar.gz` — fully self-contained release tarball

### 🔧 Usage
```bash
tar xzf TomoCurator-v1.2.2.tar.gz
cd TomoCurator-release
./run.sh
```
Then open `http://<server-ip>:8088` in your browser.

---

## What's new in v1.2.2

### 🔄 Refresh Cache button
- New **Refresh Cache** button in the toolbar: clears the browser preview cache (in-memory store + IndexedDB `TsSvCache`) and re-fetches every preview from the backend via concurrent per-frame GETs.
