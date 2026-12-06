# The first apply created single, shared resources; they become production's. The shared
# signing and sweep secrets are not moved: both environments get new ones (a rotation).
moved {
  from = module.media
  to   = module.media["production"]
}

moved {
  from = module.realtime
  to   = module.realtime["production"]
}
