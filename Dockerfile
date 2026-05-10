# Stage 1: Build
FROM node:20-alpine AS builder

WORKDIR /app

# Copy package files
COPY package.json ./
COPY tsconfig.json ./

# Install dependencies needed for build
RUN npm install

# Copy source code
COPY src/ ./src/

# Build TypeScript to dist/
RUN npm run build
# tsc doesn't copy non-JS files, so copy JSON definitions manually
RUN mkdir -p dist/data && cp src/data/*.json dist/data/

# Stage 2: Production
FROM node:20-alpine

WORKDIR /app

# Copy package files
COPY package.json ./

# Install only production dependencies
RUN npm install --omit=dev

# Copy built artifacts from the builder stage
COPY --from=builder /app/dist/ ./dist/

# Create a non-root user for security
RUN adduser -D user
USER user

# Set environment variables
ENV NODE_ENV=production
ENV PORT=8080

# Cloud Run expects the server to listen on the $PORT environment variable
EXPOSE 8080

# Start the application
CMD ["npm", "run", "start:built"]
