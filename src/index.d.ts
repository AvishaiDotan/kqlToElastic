export interface IndexPatternField {
  name: string;
  type: string;
  esTypes?: string[];
  scripted?: boolean;
}

export interface IndexPattern {
  fields: IndexPatternField[];
}

export function convertKueryToElasticSearchQuery(
  kueryExpression: string,
  indexPattern?: IndexPattern
): string;

export function kqlToElastic(
  kueryExpression: string,
  indexPattern?: IndexPattern
): string;
