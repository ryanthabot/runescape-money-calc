#!/bin/bash

# Runescape Calc - Development Environment Setup Script
# Installs dependencies and prints the commands that start each dev server.

set -e

echo "Runescape Calc - Development Environment Setup"
echo "=================================================="
echo ""

# Check for Node.js
if ! command -v node &> /dev/null; then
    echo "Error: Node.js is not installed."
    echo "Please install Node.js from https://nodejs.org/"
    exit 1
fi

NODE_VERSION=$(node -v)
echo "[ok] Node.js found: ${NODE_VERSION}"

# Check for npm
if ! command -v npm &> /dev/null; then
    echo "Error: npm is not installed."
    exit 1
fi

NPM_VERSION=$(npm -v)
echo "[ok] npm found: ${NPM_VERSION}"

echo ""
echo "Installing dependencies..."
echo ""

# Root dependencies: lint, Playwright, Electron tooling
if [ -f "package.json" ]; then
    echo "Installing root dependencies..."
    npm install
    echo "[ok] Root dependencies installed"
fi

# Install backend dependencies
if [ -d "backend" ]; then
    echo "Installing backend dependencies..."
    npm install --prefix backend
    echo "[ok] Backend dependencies installed"
else
    echo "[warn] Backend directory not found"
fi

# Install frontend dependencies
if [ -d "frontend" ]; then
    echo "Installing frontend dependencies..."
    npm install --prefix frontend
    echo "[ok] Frontend dependencies installed"
else
    echo "[warn] Frontend directory not found"
fi

echo ""
echo "=================================================="
echo "[ok] Setup complete!"
echo ""
echo "To start the development servers, use two terminals:"
echo ""
echo "  Backend (API server):"
echo "    npm run dev --prefix backend"
echo "    Runs on: http://127.0.0.1:3003"
echo ""
echo "  Frontend (React app):"
echo "    npm run dev --prefix frontend"
echo "    Runs on: http://127.0.0.1:5173"
echo ""
echo "  Desktop shell (once both servers are running):"
echo "    npm run dev:desktop"
echo ""
echo "See README.md for tests, packaging and more information."
echo "=================================================="
