/**
 * Standalone KQL to Elasticsearch Query Converter
 * Self-contained implementation with all dependencies included
 */

// ============================================================================
// PEGGY GRAMMAR PARSER (Generated from grammar.peggy)
// ============================================================================
const grammarModule = require('./grammar.js');

// ============================================================================
// NODE TYPES
// ============================================================================

// Literal Node Type
const literal = {
  KQL_NODE_TYPE_LITERAL: 'literal',
  
  isNode(node) {
    return node.type === 'literal';
  },
  
  buildNode(value, isQuoted = false) {
    return {
      type: 'literal',
      value,
      isQuoted,
    };
  },
  
  toElasticsearchQuery(node) {
    return node.value;
  },
};

// Wildcard Node Type
const wildcard = {
  KQL_WILDCARD_SYMBOL: '@kuery-wildcard@',
  KQL_NODE_TYPE_WILDCARD: 'wildcard',
  
  isNode(node) {
    return node.type === 'wildcard';
  },
  
  buildNode(value) {
    if (!value.includes('@kuery-wildcard@') && value.includes('*')) {
      return wildcard.buildNode(value.replaceAll('*', '@kuery-wildcard@'));
    }
    return {
      type: 'wildcard',
      value,
    };
  },
  
  isLoneWildcard(node) {
    const { value } = node;
    return value.includes('@kuery-wildcard@') && value.replace('@kuery-wildcard@', '').length === 0;
  },
  
  hasLeadingWildcard(node) {
    return !wildcard.isLoneWildcard(node) && node.value.startsWith('@kuery-wildcard@');
  },
  
  toElasticsearchQuery(node) {
    const { value } = node;
    return value.split('@kuery-wildcard@').join('*');
  },
  
  toQueryStringQuery(node) {
    const { value } = node;
    const escapeQueryString = (str) => str.replace(/[+\-=&|><!(){}[\]^"~*?:\\/]/g, '\\$&');
    return value.split('@kuery-wildcard@').map(escapeQueryString).join('*');
  },
  
  test(node, str) {
    const { value } = node;
    const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = value.split('@kuery-wildcard@').map(escapeRegExp).join('[\\s\\S]*');
    const regexp = new RegExp(`^${regex}$`);
    return regexp.test(str);
  },
};

// ============================================================================
// AST FUNCTIONS
// ============================================================================

const ast = {
  toElasticsearchQuery(node, indexPattern, config = {}, context) {
    if (!node || !node.type || !nodeTypes[node.type]) {
      return ast.toElasticsearchQuery(
        functionNode.buildNodeWithArgumentNodes('and', []),
        indexPattern
      );
    }
    const nodeType = nodeTypes[node.type];
    return nodeType.toElasticsearchQuery(node, indexPattern, config, context);
  },
  
  fromLiteralExpression(expression, parseOptions = {}) {
    return grammarModule.parse(expression, {
      ...parseOptions,
      startRule: 'Literal',
      helpers: { nodeTypes },
    });
  },
};

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function getFields(node, indexPattern) {
  if (!indexPattern) return [];
  if (literal.isNode(node)) {
    const fieldName = literal.toElasticsearchQuery(node);
    const field = indexPattern.fields.find((fld) => fld.name === fieldName);
    if (!field) return [];
    return [field];
  } else if (wildcard.isNode(node)) {
    const fields = indexPattern.fields.filter((fld) => wildcard.test(node, fld.name));
    return fields;
  }
  return [];
}

function getFullFieldNameNode(rootNameNode, indexPattern, nestedPath) {
  const fullFieldNameNode = {
    ...rootNameNode,
    value: nestedPath ? `${nestedPath}.${rootNameNode.value}` : rootNameNode.value,
  };
  
  if (!indexPattern || (wildcard.isNode(fullFieldNameNode) && !nestedPath)) {
    return fullFieldNameNode;
  }
  
  return fullFieldNameNode;
}

// ============================================================================
// FUNCTIONS
// ============================================================================

// IS Function
const isFunction = {
  KQL_FUNCTION_IS: 'is',
  
  isNode(node) {
    return node.function === 'is';
  },
  
  buildNodeParams(fieldName, value) {
    const fieldNode = typeof fieldName === 'string'
      ? ast.fromLiteralExpression(fieldName)
      : literal.buildNode(fieldName);
    const valueNode = typeof value === 'string'
      ? ast.fromLiteralExpression(value)
      : literal.buildNode(value);
    return {
      arguments: [fieldNode, valueNode],
    };
  },
  
  toElasticsearchQuery(node, indexPattern, config = {}, context = {}) {
    const [fieldNameArg, valueArg] = node.arguments;
    
    const isExistsQuery = wildcard.isNode(valueArg) && wildcard.isLoneWildcard(valueArg);
    const isAllFieldsQuery = wildcard.isNode(fieldNameArg) && wildcard.isLoneWildcard(fieldNameArg);
    const isMatchAllQuery = isExistsQuery && isAllFieldsQuery;
    
    if (isMatchAllQuery) {
      return { match_all: {} };
    }
    
    const fullFieldNameArg = getFullFieldNameNode(
      fieldNameArg,
      indexPattern,
      context?.nested ? context.nested.path : undefined
    );
    const value = valueArg !== undefined ? ast.toElasticsearchQuery(valueArg) : valueArg;
    const type = valueArg.isQuoted ? 'phrase' : 'best_fields';
    
    if (fullFieldNameArg.value === null) {
      if (wildcard.isNode(valueArg)) {
        return {
          query_string: {
            query: wildcard.toQueryStringQuery(valueArg),
          },
        };
      }
      return {
        multi_match: {
          type,
          query: value,
          lenient: true,
        },
      };
    }
    
    const fields = indexPattern ? getFields(fullFieldNameArg, indexPattern) : [];
    
    if (fields && fields.length === 0) {
      fields.push({
        name: ast.toElasticsearchQuery(fullFieldNameArg),
        scripted: false,
        type: '',
      });
    }
    
    const queries = fields.reduce((accumulator, field) => {
      const isKeywordField = field.esTypes?.length === 1 && field.esTypes.includes('keyword');
      
      if (isExistsQuery) {
        return [
          ...accumulator,
          {
            exists: {
              field: field.name,
            },
          },
        ];
      } else if (wildcard.isNode(valueArg)) {
        const query = isKeywordField
          ? {
              wildcard: {
                [field.name]: {
                  value: wildcard.toQueryStringQuery(valueArg),
                  ...(typeof config.caseInsensitive === 'boolean' && {
                    case_insensitive: config.caseInsensitive,
                  }),
                },
              },
            }
          : {
              query_string: {
                fields: [field.name],
                query: wildcard.toQueryStringQuery(valueArg),
              },
            };
        return [...accumulator, query];
      } else if (field.type === 'date') {
        return [
          ...accumulator,
          {
            range: {
              [field.name]: {
                gte: value,
                lte: value,
              },
            },
          },
        ];
      } else if (isKeywordField) {
        return [
          ...accumulator,
          {
            term: {
              [field.name]: {
                value,
                ...(typeof config.caseInsensitive === 'boolean' && {
                  case_insensitive: config.caseInsensitive,
                }),
              },
            },
          },
        ];
      } else {
        const queryType = type === 'phrase' ? 'match_phrase' : 'match';
        return [
          ...accumulator,
          {
            [queryType]: {
              [field.name]: value,
            },
          },
        ];
      }
    }, []);
    
    return {
      bool: {
        should: queries || [],
        minimum_should_match: 1,
      },
    };
  },
};

// RANGE Function
const rangeFunction = {
  KQL_FUNCTION_RANGE: 'range',
  
  isNode(node) {
    return node.function === 'range';
  },
  
  buildNodeParams(fieldName, operator, value) {
    const fieldNameArg = ast.fromLiteralExpression(fieldName);
    const valueArg = literal.buildNode(value);
    return { arguments: [fieldNameArg, operator, valueArg] };
  },
  
  toElasticsearchQuery(node, indexPattern, config = {}, context = {}) {
    const [fieldNameArg, operatorArg, valueArg] = node.arguments;
    const fullFieldNameArg = getFullFieldNameNode(
      fieldNameArg,
      indexPattern,
      context?.nested ? context.nested.path : undefined
    );
    const fields = indexPattern ? getFields(fullFieldNameArg, indexPattern) : [];
    
    if (fields && fields.length === 0) {
      fields.push({
        name: ast.toElasticsearchQuery(fullFieldNameArg),
        scripted: false,
        type: '',
      });
    }
    
    const queries = fields.map((field) => {
      const queryParams = {
        [operatorArg]: ast.toElasticsearchQuery(valueArg),
      };
      
      return {
        range: {
          [field.name]: queryParams,
        },
      };
    });
    
    return {
      bool: {
        should: queries,
        minimum_should_match: 1,
      },
    };
  },
};

// AND Function
const andFunction = {
  KQL_FUNCTION_AND: 'and',
  
  isNode(node) {
    return node.function === 'and';
  },
  
  buildNodeParams(children) {
    return {
      arguments: children,
    };
  },
  
  toElasticsearchQuery(node, indexPattern, config = {}, context = {}) {
    const { filtersInMustClause } = config;
    const children = node.arguments || [];
    const key = filtersInMustClause ? 'must' : 'filter';
    
    return {
      bool: {
        [key]: children.map((child) => {
          return ast.toElasticsearchQuery(child, indexPattern, config, context);
        }),
      },
    };
  },
};

// OR Function
const orFunction = {
  KQL_FUNCTION_OR: 'or',
  
  isNode(node) {
    return node.function === 'or';
  },
  
  buildNodeParams(children) {
    return {
      arguments: children,
    };
  },
  
  toElasticsearchQuery(node, indexPattern, config = {}, context = {}) {
    const children = node.arguments || [];
    
    return {
      bool: {
        should: children.map((child) => {
          return ast.toElasticsearchQuery(child, indexPattern, config, context);
        }),
        minimum_should_match: 1,
      },
    };
  },
};

// NOT Function
const notFunction = {
  KQL_FUNCTION_NOT: 'not',
  
  isNode(node) {
    return node.function === 'not';
  },
  
  buildNodeParams(child) {
    return {
      arguments: [child],
    };
  },
  
  toElasticsearchQuery(node, indexPattern, config = {}, context = {}) {
    const [argument] = node.arguments;
    
    return {
      bool: {
        must_not: ast.toElasticsearchQuery(argument, indexPattern, config, context),
      },
    };
  },
};

// EXISTS Function
const existsFunction = {
  KQL_FUNCTION_EXISTS: 'exists',
  
  isNode(node) {
    return node.function === 'exists';
  },
  
  buildNodeParams(fieldName) {
    return {
      arguments: [literal.buildNode(fieldName)],
    };
  },
  
  toElasticsearchQuery(node, indexPattern, config = {}, context = {}) {
    const [fieldNameArg] = node.arguments;
    const fullFieldNameArg = {
      ...fieldNameArg,
      value: context?.nested ? `${context.nested.path}.${fieldNameArg.value}` : fieldNameArg.value,
    };
    const fieldName = literal.toElasticsearchQuery(fullFieldNameArg);
    
    return {
      exists: { field: fieldName },
    };
  },
};

// NESTED Function
const nestedFunction = {
  KQL_FUNCTION_NESTED: 'nested',
  
  isNode(node) {
    return node.function === 'nested';
  },
  
  buildNodeParams(path, child) {
    const pathNode = typeof path === 'string' ? ast.fromLiteralExpression(path) : literal.buildNode(path);
    return {
      arguments: [pathNode, child],
    };
  },
  
  toElasticsearchQuery(node, indexPattern, config = {}, context = {}) {
    const [path, child] = node.arguments;
    const stringPath = ast.toElasticsearchQuery(path);
    const fullPath = context?.nested?.path ? `${context.nested.path}.${stringPath}` : stringPath;
    
    return {
      nested: {
        path: fullPath,
        query: ast.toElasticsearchQuery(child, indexPattern, config, {
          ...context,
          nested: { path: fullPath },
        }),
        score_mode: 'none',
        ...(typeof config.nestedIgnoreUnmapped === 'boolean' && {
          ignore_unmapped: config.nestedIgnoreUnmapped,
        }),
      },
    };
  },
};

// Functions Collection
const functions = {
  is: isFunction,
  and: andFunction,
  or: orFunction,
  not: notFunction,
  range: rangeFunction,
  exists: existsFunction,
  nested: nestedFunction,
};

// Function Node Type
const functionNode = {
  KQL_NODE_TYPE_FUNCTION: 'function',
  
  isNode(node) {
    return node.type === 'function';
  },
  
  buildNode(functionName, ...args) {
    const kueryFunction = functions[functionName];
    if (!kueryFunction) {
      throw new Error(`Unknown function "${functionName}"`);
    }
    
    return {
      type: 'function',
      function: functionName,
      ...kueryFunction.buildNodeParams(...args),
    };
  },
  
  buildNodeWithArgumentNodes(functionName, args) {
    if (!functions[functionName]) {
      throw new Error(`Unknown function "${functionName}"`);
    }
    
    return {
      type: 'function',
      function: functionName,
      arguments: args,
    };
  },
  
  toElasticsearchQuery(node, indexPattern, config, context) {
    if (functions.and.isNode(node))
      return functions.and.toElasticsearchQuery(node, indexPattern, config, context);
    if (functions.exists.isNode(node))
      return functions.exists.toElasticsearchQuery(node, indexPattern, config, context);
    if (functions.is.isNode(node))
      return functions.is.toElasticsearchQuery(node, indexPattern, config, context);
    if (functions.nested.isNode(node))
      return functions.nested.toElasticsearchQuery(node, indexPattern, config, context);
    if (functions.not.isNode(node))
      return functions.not.toElasticsearchQuery(node, indexPattern, config, context);
    if (functions.or.isNode(node))
      return functions.or.toElasticsearchQuery(node, indexPattern, config, context);
    if (functions.range.isNode(node))
      return functions.range.toElasticsearchQuery(node, indexPattern, config, context);
    throw new Error(`Unknown KQL function: "${node.function}"`);
  },
};

// Node Types Collection
const nodeTypes = {
  function: functionNode,
  literal: literal,
  wildcard: wildcard,
};

// ============================================================================
// MOCK DATAVIEW
// ============================================================================

function createMockDataView() {
  return {
    fields: [
      { name: 'status', type: 'string', esTypes: ['keyword'], scripted: false },
      { name: 'message', type: 'string', esTypes: ['text'], scripted: false },
      { name: 'age', type: 'number', esTypes: ['long'], scripted: false },
      { name: 'count', type: 'number', esTypes: ['integer'], scripted: false },
      { name: 'price', type: 'number', esTypes: ['double'], scripted: false },
      { name: 'timestamp', type: 'date', esTypes: ['date'], scripted: false },
      { name: 'user.name', type: 'string', esTypes: ['keyword'], scripted: false },
      { name: 'user.email', type: 'string', esTypes: ['keyword'], scripted: false },
      { name: 'tags', type: 'string', esTypes: ['keyword'], scripted: false },
      { name: 'description', type: 'string', esTypes: ['text'], scripted: false },
      { name: 'active', type: 'boolean', esTypes: ['boolean'], scripted: false },
      { name: 'category', type: 'string', esTypes: ['keyword'], scripted: false },
    ],
  };
}

// ============================================================================
// MAIN CONVERSION FUNCTION
// ============================================================================

function fromKueryExpression(expression, parseOptions = {}) {
  try {
    return grammarModule.parse(expression, {
      ...parseOptions,
      helpers: { nodeTypes },
    });
  } catch (error) {
    if (error.name === 'SyntaxError') {
      throw new Error(`KQL Syntax Error: ${error.message}`);
    } else {
      throw error;
    }
  }
}

function convertKueryToElasticSearchQuery(kueryExpression, indexPattern) {
  try {
    if (!kueryExpression) {
      return '';
    }
    
    // Use provided indexPattern or create a mock one
    const dataView = indexPattern || createMockDataView();
    
    // Parse the KQL expression into an AST
    const astNode = fromKueryExpression(kueryExpression);
    
    // Convert AST to Elasticsearch query
    const esQuery = ast.toElasticsearchQuery(astNode, dataView);
    
    // Return as JSON string
    return JSON.stringify(esQuery, null, 2);
  } catch (err) {
    console.error('Error converting KQL to Elasticsearch query:', err.message);
    return '';
  }
}

module.exports = { convertKueryToElasticSearchQuery };

