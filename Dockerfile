# Build stage
FROM node:20-alpine AS builder

WORKDIR /app

# Copy package files
COPY package*.json ./
COPY tsconfig.json ./

# Install dependencies
RUN npm install

# Copy source code
COPY src ./src

# Build TypeScript
RUN npm run build

# Production stage
FROM node:20-alpine

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install production dependencies only
RUN npm install --omit=dev

# Copy built files from builder
COPY --from=builder /app/dist ./dist

# Set environment variables (these can be overridden)
ENV DB_TYPE=mssql
ENV DB_HOST=localhost
ENV DB_PORT=1433
ENV DB_USER=sa
ENV DB_PASSWORD=""
ENV DB_NAME=master
ENV DB_ENCRYPT=false

# Run as non-root user
USER node

# Start the server
CMD ["node", "dist/index.js"]
