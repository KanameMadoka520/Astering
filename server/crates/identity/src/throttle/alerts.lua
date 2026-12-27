-- No credentials, address or raw account ID in this key or its value.
local key, success = KEYS[1], ARGV[1]
if success == "1" then
    redis.call("DEL",key)
    return 0
end
local threshold = tonumber(ARGV[2])
local count = tonumber(redis.call("GET",key) or "0")
if count >= threshold then return 0 end
count = count + 1
if count == threshold then
    redis.call("SET",key,count,"EX",ARGV[4])
    return 1
end
redis.call("SET",key,count,"EX",ARGV[3])
return 0
