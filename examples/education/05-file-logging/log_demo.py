"""Create a new demo directory only; refuse to overwrite existing data."""

def main():
    import os
    directory = "mps_edu_log"
    try:
        os.mkdir(directory)
    except OSError:
        print("Cannot create new demo directory; no files written.")
        return False
    filename = directory + "/samples.csv"
    with open(filename, "w") as handle:
        handle.write("sample,value\n")
        for index in range(5):
            handle.write("%d,%d\n" % (index, index * index))
    with open(filename, "r") as handle:
        print(handle.read())
    print("Saved:", filename)
    return True

if __name__ == "__main__":
    main()
