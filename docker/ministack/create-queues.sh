set -eu

create_fifo_queue() {
  queue_name="$1"
  attributes="$2"
  aws sqs create-queue --queue-name "$queue_name" --attributes "$attributes" --query QueueUrl --output text
}

queue_arn() {
  queue_url="$1"
  aws sqs get-queue-attributes --queue-url "$queue_url" --attribute-names QueueArn --query Attributes.QueueArn --output text
}

dead_letter_queue_url=$(create_fifo_queue "$WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE" '{"FifoQueue":"true","MessageRetentionPeriod":"1209600"}')
dead_letter_queue_arn=$(queue_arn "$dead_letter_queue_url")

redrive_policy=$(printf '{\\"deadLetterTargetArn\\":\\"%s\\",\\"maxReceiveCount\\":\\"%s\\"}' "$dead_letter_queue_arn" "$MAXIMUM_RECEIVE_COUNT")
wager_transactions_attributes=$(printf '{"FifoQueue":"true","VisibilityTimeout":"%s","RedrivePolicy":"%s"}' "$VISIBILITY_TIMEOUT_SECONDS" "$redrive_policy")
wager_transactions_queue_url=$(create_fifo_queue "$WAGER_TRANSACTIONS_QUEUE" "$wager_transactions_attributes")

wagering_events_queue_url=$(create_fifo_queue "$WAGERING_EVENTS_QUEUE" '{"FifoQueue":"true"}')

echo "created $wager_transactions_queue_url"
echo "created $dead_letter_queue_url"
echo "created $wagering_events_queue_url"
