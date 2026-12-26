# English Word Search Tool (With Regex)

![Screenshot](screenshot.jpg)

A visual Regular Expression (Regex) English word search workbench designed for both vocabulary study (GRE, TOEFL, Wordle, affix/root grouping) and intuitive regex exploration.

Try it out online: [https://jon.observer/RegexDictionary](https://jon.observer/RegexDictionary)

## Features

- **370,105+ Words Off-Main-Thread Search**: Runs dictionary parsing and regex filtering in a dedicated Web Worker with automatic catastrophic-backtracking timeout protection.
- **3-Way Color-Linked Visualization**: Splits regex expressions into tokens with Chinese explanations and maps each token's color directly onto matching character spans inside every result word (hover to preview, click to lock and highlight the source range).
- **Flexible Matching & Filtering**: Toggle Whole-Word vs. Substring matching, Case Sensitivity, Word Length Range (`min`–`max`), Sorting (Alphabetical / Shortest / Longest), and List / Multi-Column Grid views.
- **Vocabulary Study Helpers**: Categorized affix/root presets, native US/UK speech pronunciation, quick dictionary lookup modal (with online definitions & external dictionary links), custom `.txt` / `.tsv` / `.csv` word list import (supports `word<Tab>definition` with deduplication), full-list export, URL query sharing, and local History / Favorites.
- **Light & Dark Themes + Mobile Workbench**: Responsive bottom navigation bar, horizontal quick-symbol strip, and touch-friendly hit targets.

## Local Development & Testing

```bash
# Install Express for the local Node server
npm install

# Start the server (default: http://localhost:3000)
npm start

# Run syntax checks and unit tests (Node.js >= 20, zero test dependencies)
npm run build
```

## Dataset

The built-in word list (`words_alpha.txt`) is sourced from [dwyl/english-words](https://github.com/dwyl/english-words).
