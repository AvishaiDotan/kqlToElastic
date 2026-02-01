const { convertKueryToElasticSearchQuery } = require('./kqlToElastic.parser.js');

module.exports = {
  convertKueryToElasticSearchQuery,
  kqlToElastic: convertKueryToElasticSearchQuery,
};
