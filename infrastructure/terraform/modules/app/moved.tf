# Before environments were split, production and preview shared one media integration; it
# stays production's. Its connections are recreated per integration (the preview one ends).
moved {
  from = awscc_amplifygen3_integration_configuration.media
  to   = awscc_amplifygen3_integration_configuration.media["production"]
}

moved {
  from = awscc_amplifygen3_integration_connection.this["translation-production"]
  to   = awscc_amplifygen3_integration_connection.translation["production"]
}

moved {
  from = awscc_amplifygen3_integration_connection.this["translation-preview"]
  to   = awscc_amplifygen3_integration_connection.translation["preview"]
}

moved {
  from = awscc_amplifygen3_integration_connection.this["media-production"]
  to   = awscc_amplifygen3_integration_connection.media["production"]
}
