# Retail Inventory System (DDD)

A Fastify API for a retail inventory system built using Domain-Driven Design (DDD) principles. This project handles complex inventory scenarios including multi-unit conversions, structured initial stock onboarding, and two-way Shopify synchronization.

## Features

- **DDD Architecture**: Clear separation between Domain, Application, and Infrastructure layers.
- **Unit of Measure (UOM)**: Support for Discrete (cases, each), Weight (kg, g), and Volume (l, ml) conversions.
- **Opening Balance**: Structured onboarding process for initial stock counts with conflict detection.
- **Shopify Integration**: Two-way sync using GraphQL Admin API and Webhooks for order stock deductions.
- **Unit Testing**: Comprehensive test suite using Jest.

## Prerequisites

- Node.js (v20+)
- npm
- PostgreSQL 16 with TimescaleDB Extension (local instance or Docker container)

## Setup Instructions

### Standard Setup

1. **Clone the repository**:
   ```bash
   git clone https://github.com/bjohnson1279/js-ddd-inventory.git
   cd js-ddd-inventory
   ```

2. **Install dependencies**:
   ```bash
   npm install
   ```

3. **Build the project**:
   ```bash
   npm run build
   ```

4. **Run the application**:
   ```bash
   # Make sure to copy .env.example to .env and configure DATABASE_URL
   npm run dev
   ```

### Running Tests

Execute unit, domain, and integration test suites using Jest:

```bash
# Run unit and application tests locally with SQLite fallback
COMPLIANCE_PRIVATE_KEY=test_key SHOPIFY_API_SECRET=fake_secret JWT_SECRET=test ENCRYPTION_KEY=test_key DATABASE_URL="file:./dev.db" DB_PASSWORD= npm test

# Run tests against local PostgreSQL / TimescaleDB instance
DATABASE_URL="postgresql://postgres:password@localhost:5432/inventory?schema=public" COMPLIANCE_PRIVATE_KEY=test_key SHOPIFY_API_SECRET=fake_secret JWT_SECRET=test ENCRYPTION_KEY=test_key npm test
```

### Docker Setup (with TimescaleDB)

The easiest way to run the application with a persistent database and the setup web app is using Docker Compose.

1. **Run with Docker Compose**:
   ```bash
   docker-compose up --build
   ```

This will start:
- A TimescaleDB PostgreSQL 16 database container (`timescale/timescaledb:latest-pg16`).
- The inventory application container (API) on port `5000`.
- The **Inventory Setup Web App** on port `3080`.

During server startup, the database wrapper automatically enables the `timescaledb` extension and converts the `dispatch_records` table to a hypertable partitioned by `dispatched_at`.

### Initial Inventory Setup

Once the containers are running, navigate to `http://localhost:3080` to access the setup web app. This tool allows you to initialize your inventory with your first stock counts across any SKU and location.

## Environment Variables

| Variable | Description | Default |
|---|---|---|
| `PORT` | The port the server listens on | `5000` |
| `DB_HOST` | PostgreSQL host (set this to enable Postgres) | - |
| `DB_PORT` | PostgreSQL port | `5432` |
| `DB_USER` | PostgreSQL user | `postgres` |
| `DB_PASSWORD` | PostgreSQL password | `password` |
| `DB_NAME` | PostgreSQL database name | `inventory` |
| `SHOPIFY_API_SECRET` | Shopify App API Secret | - |
| `SHOPIFY_SHOP_URL` | Shopify Shop URL | - |
| `SHOPIFY_ACCESS_TOKEN` | Shopify Admin Access Token | - |
| `DATABASE_URL` | PostgreSQL connection string | `postgresql://postgres:password@127.0.0.1:5432/inventory?schema=public` |
| `JWT_SECRET` | Secret key used for signing authentication tokens | - |
| `ALLOW_MULTIPLE_ORGANIZATIONS` | Set to `true` only in test environments. Each installation holds one organization, because stock and products are not separated between organizations | `false` |
| `KAFKA_URL` | Kafka broker URL for event streaming | `host.docker.internal:9092` |
| `COMPLIANCE_PRIVATE_KEY` | Private signing key for immutable compliance ledger records | - |
| `ENCRYPTION_KEY` | AES-256 cryptographic key used for sensitive payload encryption | - |
| `QUICKBOOKS_REALM_ID` | QuickBooks Company ID | - |
| `QUICKBOOKS_ACCESS_TOKEN` | QuickBooks API Access Token | - |
| `QUICKBOOKS_ENVIRONMENT` | Set to 'production' for live sync | `sandbox` |

## Project Structure

- `src/domain`: Core business logic (Aggregates, Value Objects, Entities, Services).
- `src/application`: Use cases and ports (interfaces for infrastructure).
- `src/infrastructure`: External implementations (Database, Shopify Client, HTTP Controllers/Routes).
- `tests`: Unit tests for domain and application layers.

## Documentation

- [API Documentation](API.md): Detailed usage of all API endpoints.
- [OpenAPI Specification](docs/openapi.yaml): OpenAPI 3.1 specification for the inventory REST API.
- [Design Plans](plan/): Detailed DDD design documents for various features.
