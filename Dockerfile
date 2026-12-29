FROM node:22-alpine

WORKDIR /app

# Install dependencies
COPY package*.json ./
RUN npm install

# Copy source code
COPY . .

# Build TypeScript
RUN npm run build

# Expose port
EXPOSE 3000

# Run compiled backend. With RUN_MIGRATIONS=true (set it in Railway) pending
# Prisma migrations are applied first; if one fails the container exits instead
# of serving against a half-migrated database.
CMD ["sh", "-c", "if [ \"$RUN_MIGRATIONS\" = \"true\" ]; then npx prisma migrate deploy || exit 1; fi; exec node dist/index.js"]
