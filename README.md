# Post Pal

Self-hosted web app for purchasing and printing Deutsche Post / DHL shipping labels. Connects to the DHL Internetmarke API (Portokasse), stores purchased label PDFs locally, and can print directly to a label printer via CUPS/IPP.

## Requirements

- Docker + Docker Compose
- DHL Business Customer account with Internetmarke API access (API key + Portokasse credentials)

## Setup

**1. Copy and fill in credentials**

```sh
cp .env.example .env
```

At minimum, set your DHL credentials:

```env
DHL_API_KEY=...
DHL_API_SECRET=...
DHL_PORTOKASSE_LOGIN=...
DHL_PORTOKASSE_PASSWORD=...
```

**2. Start**

```sh
docker compose up -d
```

Open `http://localhost:3001` and set sender address and printer in Settings.

Further options (CM orders, top-ups, DHL Paket): `.env.example`.

## Printing

Two modes, selectable in the UI:

- **Direct print** — sends the label PDF to a CUPS server via IPP. Server URL and printer name: Settings → Printer. Works with label printers (DYMO, Brother, etc.).
- **Download** — downloads the cropped PDF for manual printing.

## Updating product prices

Product prices are in `public/products.json`, mounted as a read-only volume. Edit the file and restart the container — no rebuild needed.

```sh
docker compose up -d --force-recreate
```

## Label storage

Purchased label PDFs are stored in a named Docker volume (`labels-data`). Labels are automatically deleted after `RETENTION_DAYS` days (default: 60).
