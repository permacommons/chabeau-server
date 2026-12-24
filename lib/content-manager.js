import fs from 'fs/promises';
import path from 'path';
import ConfigLoader from './config-loader.js';

/**
 * Content categories, keyed by directory name under the content path.
 * `grouped` categories are scanned recursively and indexed by subcategory
 * (code language, link complexity); all others are flat lists.
 */
const CATEGORIES = {
  'code-blocks': { label: 'code block', description: 'code block content', grouped: true },
  'long-responses': { label: 'long response', description: 'long response content' },
  'tables': { label: 'table', description: 'markdown table content' },
  'rich-markdown': { label: 'rich markdown', description: 'rich markdown content' },
  'links': { label: 'link', description: 'linked content', grouped: true },
  'terminal-breaking-emoji': { label: 'terminal-breaking emoji', description: 'terminal-breaking emoji content' },
  'international-text': { label: 'international text', description: 'international text content' },
  'terminal-edge-cases': { label: 'terminal edge case', description: 'terminal edge case content' }
};

const LINK_COMPLEXITY = { 1: 'simple', 2: 'complex', 3: 'table-embedded' };
const DEFAULT_MAX_PARAGRAPHS = 6;

function createRegistry() {
  return Object.fromEntries(
    Object.entries(CATEGORIES).map(([category, { grouped }]) => [category, grouped ? {} : []])
  );
}

/**
 * Decode \u{...} escapes, which let edge-case files describe control
 * characters without containing raw bytes that would garble editors and diffs.
 */
function decodeEscapes(text) {
  return text.replace(/\\u\{([0-9a-f]{1,6})\}/gi, (escape, hex) => {
    const codePoint = parseInt(hex, 16);
    return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : escape;
  });
}

/**
 * ContentManager class for managing test content in the ELIZA chatbot server
 * Provides filesystem-based content organization with TOML configuration
 */
class ContentManager {
  constructor(contentPath = './test-content') {
    this.contentPath = contentPath;
    this.configLoader = new ConfigLoader(path.join(contentPath, 'config.toml'));
    this.config = null;
    this.contentRegistry = createRegistry();
    this.isLoaded = false;
    this.loadErrors = [];
  }

  /**
   * Load all content from filesystem and configuration
   * @returns {Promise<void>}
   */
  async loadContent() {
    try {
      // Clear previous errors
      this.loadErrors = [];
      
      // Load configuration first
      this.config = await this._loadConfig();
      
      this.contentRegistry = createRegistry();
      for (const category of Object.keys(CATEGORIES)) {
        await this._loadCategory(category);
      }

      // Check if we have any content loaded
      const totalContent = this._getTotalContentCount();
      if (totalContent === 0) {
        console.warn('No content files were loaded successfully. Commands requiring external content will return empty output until files are provided.');
        this.isLoaded = false;
      } else {
        this.isLoaded = true;
        console.log(`Content loading completed successfully. Loaded ${totalContent} content items.`);
      }
      
      // Log any errors that occurred during loading
      if (this.loadErrors.length > 0) {
        console.warn(`${this.loadErrors.length} errors occurred during content loading:`);
        this.loadErrors.forEach(error => console.warn(`  - ${error}`));
      }
      
    } catch (error) {
      console.error('Critical error during content loading:', error.message);
      this.loadErrors.push(`Critical error: ${error.message}`);
      this.isLoaded = false;
    }
  }

  /**
   * Get a random code block, optionally filtered by language
   * @param {string|null} language - Programming language filter (optional)
   * @returns {string} Fenced markdown code block
   */
  getCodeBlock(language = null) {
    const [codeBlock] = this._getItems('code-blocks', 1, language);
    return codeBlock ? `\`\`\`${codeBlock.subcategory}\n${codeBlock.content}\n\`\`\`` : '';
  }

  /**
   * Get long response paragraphs
   * @param {number} count - Number of paragraphs to return
   * @returns {string} Long response content
   */
  getLongResponse(count = 1) {
    return this._getJoined('long-responses', this._limitParagraphs('long-responses', count));
  }

  /**
   * Get rich markdown paragraphs
   * @param {number} count - Number of paragraphs to return
   * @returns {string} Rich markdown content
   */
  getRichMarkdown(count = 1) {
    return this._getJoined('rich-markdown', this._limitParagraphs('rich-markdown', count));
  }

  /**
   * Get markdown table content
   * @param {number} count - Number of tables to return
   * @returns {string} Markdown table content
   */
  getMarkdownTable(count = 1) {
    return this._getJoined('tables', count);
  }

  /**
   * Get content with embedded links
   * @param {number} complexity - Complexity level (1=simple, 2=complex, 3=table-embedded)
   * @returns {string} Content with links
   */
  getLinkedContent(complexity = 1) {
    return this._getJoined('links', 1, LINK_COMPLEXITY[complexity] || 'simple');
  }

  /**
   * Get terminal-breaking emoji content
   * @param {number} count - Number of items to return
   * @returns {string} Terminal-breaking emoji content
   */
  getTerminalBreakingEmoji(count = 1) {
    return this._getJoined('terminal-breaking-emoji', count);
  }

  /**
   * Get international text content
   * @param {number} count - Number of items to return
   * @returns {string} International text content
   */
  getInternationalText(count = 1) {
    return this._getJoined('international-text', count);
  }

  /**
   * Get a terminal edge case: a specific one by name, or a random one
   * @param {string|null} name - Filename without extension (optional)
   * @returns {string} Edge case content, or '' if there is no such case
   */
  getTerminalEdgeCase(name = null) {
    if (!name) {
      return this._getJoined('terminal-edge-cases', 1);
    }
    const item = this.contentRegistry['terminal-edge-cases']
      .find(({ metadata }) => path.parse(metadata.filename).name === name);
    return item ? item.content : '';
  }

  /**
   * List the names accepted by getTerminalEdgeCase
   * @returns {string[]} Sorted edge case names
   */
  getTerminalEdgeCaseNames() {
    return this.contentRegistry['terminal-edge-cases']
      .map(({ metadata }) => path.parse(metadata.filename).name)
      .sort();
  }

  /**
   * Select random items, logging guidance if none are available
   * @private
   */
  _getItems(category, count, subcategory = null) {
    const selected = this.isLoaded
      ? this._selectRandomContent(category, count, subcategory)
      : [];
    if (selected.length === 0) {
      this._logMissingContent(category, subcategory);
    }
    return selected;
  }

  /** @private */
  _getJoined(category, count, subcategory = null) {
    return this._getItems(category, count, subcategory).map(item => item.content).join('\n\n');
  }

  /** @private */
  _limitParagraphs(category, count) {
    return Math.min(count, this.config?.content?.[category]?.max_paragraphs || DEFAULT_MAX_PARAGRAPHS);
  }

  /**
   * Load TOML configuration
   * @private
   * @returns {Promise<Object>} Configuration object
   */
  async _loadConfig() {
    return await this.configLoader.loadConfig();
  }

  /**
   * Scan directory for content files
   * @private
   * @param {string} dirPath - Directory path to scan
   * @param {string} category - Content category
   * @returns {Promise<Array>} Array of content items
   */
  async _scanDirectory(dirPath, category) {
    const contentItems = [];
    
    try {
      // Check if directory exists
      const stats = await fs.stat(dirPath);
      if (!stats.isDirectory()) {
        console.warn(`Path is not a directory: ${dirPath}`);
        return contentItems;
      }

      // Read directory contents
      const entries = await fs.readdir(dirPath, { withFileTypes: true });
      
      for (const entry of entries) {
        const fullPath = path.join(dirPath, entry.name);
        
        if (entry.isDirectory()) {
          if (CATEGORIES[category]?.grouped) {
            const subItems = await this._scanDirectory(fullPath, category);
            contentItems.push(...subItems);
          }
        } else if (entry.isFile()) {
          // Skip hidden files and non-content files
          if (entry.name.startsWith('.') || entry.name.startsWith('~')) {
            continue;
          }
          
          try {
            const contentItem = await this._readContentFile(fullPath);
            if (contentItem) {
              contentItems.push(contentItem);
            }
          } catch (error) {
            console.warn(`Failed to read content file ${fullPath}:`, error.message);
          }
        }
      }
      
    } catch (error) {
      if (error.code === 'ENOENT') {
        console.warn(`Directory not found: ${dirPath}`);
      } else {
        console.error(`Error scanning directory ${dirPath}:`, error.message);
      }
    }
    
    return contentItems;
  }

  /**
   * Read and validate content file
   * @private
   * @param {string} filePath - Path to content file
   * @returns {Promise<Object>} Content item object
   */
  async _readContentFile(filePath) {
    try {
      const stats = await fs.stat(filePath);
      const content = await fs.readFile(filePath, 'utf8');
      
      // Basic validation - ensure content is not empty
      if (!content.trim()) {
        console.warn(`Empty content file: ${filePath}`);
        return null;
      }
      
      // Parse file path to determine category and subcategory
      const relativePath = path.relative(this.contentPath, filePath);
      const pathParts = relativePath.split(path.sep);
      
      const category = pathParts[0];
      if (!CATEGORIES[category]) {
        console.warn(`Unknown content category for file: ${filePath}`);
        return null;
      }

      let subcategory = null;
      if (category === 'code-blocks') {
        subcategory = pathParts[1];
      } else if (category === 'links') {
        // Complexity is derived from the file or directory name
        if (relativePath.includes('simple')) {
          subcategory = 'simple';
        } else if (relativePath.includes('complex')) {
          subcategory = 'complex';
        } else if (relativePath.includes('table')) {
          subcategory = 'table-embedded';
        } else {
          subcategory = 'simple';
        }
      }

      const trimmed = content.trim();

      return {
        category,
        subcategory,
        content: category === 'terminal-edge-cases' ? decodeEscapes(trimmed) : trimmed,
        metadata: {
          filename: path.basename(filePath),
          path: filePath,
          relativePath,
          size: stats.size,
          modified: stats.mtime
        }
      };
      
    } catch (error) {
      console.error(`Error reading content file ${filePath}:`, error.message);
      return null;
    }
  }

  /**
   * Select random content from category
   * @private
   * @param {string} category - Content category
   * @param {number} count - Number of items to select
   * @param {string|null} subcategory - Restrict grouped categories to one group
   * @returns {Array} Selected content items
   */
  _selectRandomContent(category, count = 1, subcategory = null) {
    const entries = this.contentRegistry[category] || [];
    const available = subcategory
      ? entries[subcategory] || []
      : Object.values(entries).flat();

    // Fisher-Yates shuffle
    const shuffled = [...available];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }

    return shuffled.slice(0, count);
  }

  /**
   * Load one category from the filesystem into the registry.
   * Failures are recorded so that other categories still load.
   * @private
   */
  async _loadCategory(category) {
    const { label, grouped } = CATEGORIES[category];
    try {
      const items = await this._scanDirectory(path.join(this.contentPath, category), category);

      if (grouped) {
        const groups = {};
        for (const item of items) {
          (groups[item.subcategory] ??= []).push(item);
        }
        this.contentRegistry[category] = groups;
      } else {
        this.contentRegistry[category] = items;
      }

      console.log(`Loaded ${items.length} ${label} files`);
      if (items.length === 0) {
        this.loadErrors.push(`No ${label} files found`);
      }
    } catch (error) {
      const errorMsg = `Failed to load ${category.replaceAll('-', ' ')}: ${error.message}`;
      console.error(errorMsg);
      this.loadErrors.push(errorMsg);
    }
  }

  /**
   * Log where to add files when a command has no content to return
   * @private
   */
  _logMissingContent(category, subcategory = null) {
    let { description } = CATEGORIES[category];
    let targetPath = path.join(this.contentPath, category);
    if (category === 'code-blocks') {
      targetPath = path.join(targetPath, subcategory || '<language>');
    }
    if (subcategory) {
      description += ` (${subcategory})`;
    }

    const reason = this.isLoaded
      ? `No ${description} could be found.`
      : `The ${description} is unavailable because the registry has not been loaded.`;

    console.error(`[ContentManager] ${reason} Place files under ${targetPath} and reload the server after adding them.`);
  }

  /** @private */
  _countItems(category) {
    return Object.values(this.contentRegistry[category]).flat().length;
  }

  /**
   * Get total count of loaded content items
   * @private
   * @returns {number} Total content count
   */
  _getTotalContentCount() {
    return Object.keys(CATEGORIES).reduce((total, category) => total + this._countItems(category), 0);
  }

  /**
   * Get loading status and statistics
   * @returns {Object} Status information
   */
  getStatus() {
    return {
      isLoaded: this.isLoaded,
      totalContent: this._getTotalContentCount(),
      contentBreakdown: {
        codeBlocks: {
          total: this._countItems('code-blocks'),
          languages: Object.keys(this.contentRegistry['code-blocks']).length
        },
        longResponses: this._countItems('long-responses'),
        richMarkdown: this._countItems('rich-markdown'),
        tables: this._countItems('tables'),
        links: {
          total: this._countItems('links'),
          complexityLevels: Object.keys(this.contentRegistry['links']).length
        },
        terminalBreakingEmoji: this._countItems('terminal-breaking-emoji'),
        internationalText: this._countItems('international-text'),
        terminalEdgeCases: this._countItems('terminal-edge-cases')
      },
      errors: this.loadErrors,
      configPath: this.configLoader.configPath,
      contentPath: this.contentPath
    };
  }
}

export default ContentManager;
