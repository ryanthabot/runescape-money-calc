#!/bin/bash

# Runescape Calc - Development Environment Setup Script
# This script initializes and starts the development environment

set -e

echo "🎮 Runescape Calc - Development Environment Setup"
echo "=================================================="
echo ""

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Check for Node.js
if ! command -v node &> /dev/null; then
    echo -e "${RED}Error: Node.js is not installed.${NC}"
    echo "Please install Node.js from https://nodejs.org/"
    exit 1
fi

NODE_VERSION=$(node -v)
echo -e "${GREEN}✓ Node.js found: ${NODE_VERSION}${NC}"

# Check for npm
if ! command -v npm &> /dev/null; then
    echo -e "${RED}Error: npm is not installed.${NC}"
    exit 1
fi

NPM_VERSION=$(npm -v)
echo -e "${GREEN}✓ npm found: ${NPM_VERSION}${NC}"

echo ""
echo "Installing dependencies..."
echo ""

# Install backend dependencies
if [ -d "backend" ]; then
    echo "📦 Installing backend dependencies..."
    cd backend
    npm install
    cd ..
    echo -e "${GREEN}✓ Backend dependencies installed${NC}"
else
    echo -e "${YELLOW}⚠ Backend directory not found - will be created during setup${NC}"
fi

# Install frontend dependencies
if [ -d "frontend" ]; then
    echo "📦 Installing frontend dependencies..."
    cd frontend
    npm install
    cd ..
    echo -e "${GREEN}✓ Frontend dependencies installed${NC}"
else
    echo -e "${YELLOW}⚠ Frontend directory not found - will be created during setup${NC}"
fi

echo ""
echo "=================================================="
echo -e "${GREEN}✓ Setup complete!${NC}"
echo ""
echo "To start the development servers:"
echo ""
echo "  Backend (API Server):"
echo "    cd backend && npm run dev"
echo "    Runs on: http://localhost:3001"
echo ""
echo "  Frontend (React App):"
echo "    cd frontend && npm start"
echo "    Runs on: http://localhost:3000"
echo ""
echo "Or run both concurrently (if set up):"
echo "    npm run dev"
echo ""
echo "=================================================="
echo "📖 See README.md for more information"
echo ""
